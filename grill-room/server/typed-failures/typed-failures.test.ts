import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConsistencyFacts } from "../consistency.js";
import type { CliInvocation, CliOutcome, CliRunner } from "../interviewer/claude-cli.js";
import {
  consistencyFindingsResult,
  consistencySpecMarkdown,
  consistencyTickets,
} from "../interviewer/fake.js";
import { aCheckConsistencyRequest } from "../interviewer/test-fixtures.js";
import type { AttemptRecorder } from "../turn-recorder.js";
import type { AcceptFindings, AskOnce, CliSettings } from "./contract.js";
import { acceptFindings as effectAcceptFindings } from "./effect/accept-findings.js";
import { askOnce as effectAskOnce } from "./effect/ask-once.js";
import { acceptFindings as plainAcceptFindings } from "./plain/accept-findings.js";
import { askOnce as plainAskOnce } from "./plain/ask-once.js";

/** The rows of the ticket's table, run against both versions. No test starts a process. */
const versions: [string, { askOnce: AskOnce; acceptFindings: AcceptFindings }][] = [
  ["A (Effect)", { askOnce: effectAskOnce, acceptFindings: effectAcceptFindings }],
  ["B (plain)", { askOnce: plainAskOnce, acceptFindings: plainAcceptFindings }],
];

const LIMIT_MS = 10_000;

const settings: CliSettings = {
  command: "claude",
  cwd: tmpdir(),
  env: {},
  readToolCalls: () => ({ Read: 2 }),
};

const facts: ConsistencyFacts = {
  specMarkdown: consistencySpecMarkdown(),
  tickets: consistencyTickets(),
  settledKeys: ["storage"],
};

const valid = consistencyFindingsResult();
const [firstFinding, ...otherFindings] = valid.findings;
const unsupported = {
  findings: [
    { ...firstFinding!, at: { ...firstFinding!.at, quote: "words the spec does not have" } },
    ...otherFindings,
  ],
};

function envelope(structuredOutput: unknown): string {
  return JSON.stringify({
    structured_output: structuredOutput,
    session_id: "session-1",
    is_error: false,
    total_cost_usd: 0.25,
  });
}

const exit = (exitCode: number, stdout: string, stderr = ""): CliOutcome => ({
  stdout,
  stderr,
  exitCode,
});

type Reply = (invocation: CliInvocation) => Promise<CliOutcome>;
const now =
  (outcome: CliOutcome): Reply =>
  () =>
    Promise.resolve(outcome);
const after =
  (ms: number, outcome: CliOutcome): Reply =>
  () =>
    new Promise((resolve) => setTimeout(() => resolve(outcome), ms));
const never: Reply = () => new Promise(() => {});

function enoent(): CliOutcome {
  const spawnError: NodeJS.ErrnoException = new Error("spawn claude ENOENT");
  spawnError.code = "ENOENT";
  return { stdout: "", stderr: "", exitCode: null, spawnError };
}

function fakeCli(replies: Reply[]) {
  const invocations: CliInvocation[] = [];
  const runCli: CliRunner = (invocation) => {
    const reply = replies[invocations.length];
    invocations.push(invocation);
    if (!reply) throw new Error("No reply queued for this call.");
    return reply(invocation);
  };
  return { invocations, runCli };
}

function stubRecorder() {
  const log: [string, string][] = [];
  const recorder: AttemptRecorder = {
    observer: {},
    refused: async (reason) => void log.push(["refused", reason]),
    noted: async (note) => void log.push(["noted", note]),
  };
  return { log, recorder };
}

describe.each(versions)("%s", (_, { askOnce, acceptFindings }) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function check(replies: Reply[], recorder = stubRecorder()) {
    const cli = fakeCli(replies);
    const running = acceptFindings(
      ({ rejectionReason }) =>
        askOnce(cli.runCli, aCheckConsistencyRequest({ rejectionReason }), LIMIT_MS, settings),
      facts,
      recorder.recorder,
    );
    // Keeps a rejection handled while the clock is driven.
    running.catch(() => {});
    for (let step = 0; step < 30; step += 1) await vi.advanceTimersByTimeAsync(1_000);
    return { outcome: await running, invocations: cli.invocations, log: recorder.log };
  }

  it("accepts valid, supported findings", async () => {
    const { outcome, invocations, log } = await check([now(exit(0, envelope(valid)))]);
    expect(outcome).toEqual({ ok: true, result: valid, dropped: null });
    expect(invocations).toHaveLength(1);
    expect(invocations[0]!.signal?.aborted).toBe(false);
    expect(log).toEqual([]);
  });

  it.each([
    [
      "a 429 on stderr",
      exit(1, "", "HTTP 429"),
      "rate-limited",
      "The Claude subscription is rate limited right now. This is not an interviewer failure: wait and retry the turn.",
    ],
    [
      "not logged in on stderr",
      exit(1, "", "You are not logged in"),
      "not-logged-in",
      "The Claude Code command line is not logged in. Run `claude` once and sign in, then retry.",
    ],
    [
      "text that matches no pattern",
      exit(1, "", "something broke"),
      "failed",
      "The interviewer turn failed (exit code 1).",
    ],
    [
      "a spawn error ENOENT",
      enoent(),
      "cli-missing",
      "The Claude Code command line could not be found. Install it and make sure `claude` is on the PATH.",
    ],
    [
      "output that is not JSON",
      exit(0, "not json"),
      "malformed-output",
      "The interviewer returned output that is not JSON.",
    ],
    [
      "JSON that does not fit the result schema",
      exit(0, envelope({ findings: "none" })),
      "malformed-output",
      "The interviewer returned a result that does not match the expected shape.",
    ],
  ])("stops after one call on %s", async (_name, reply, code, message) => {
    const { outcome, invocations, log } = await check([now(reply)]);
    expect(outcome).toMatchObject({ ok: false, failure: { code, message } });
    expect(invocations).toHaveLength(1);
    expect(log).toEqual([]);
  });

  it("sends an unsupported quote back once, then accepts", async () => {
    const { outcome, invocations, log } = await check([
      now(exit(0, envelope(unsupported))),
      now(exit(0, envelope(valid))),
    ]);
    expect(outcome).toEqual({ ok: true, result: valid, dropped: null });
    expect(invocations).toHaveLength(2);
    expect(log).toEqual([
      ["refused", expect.stringContaining('"words the spec does not have"')],
    ]);
    // The reason reaches the model.
    expect(invocations[1]!.args.join("\n")).toContain("words the spec does not have");
  });

  it("keeps the supported findings of a third unsupported answer", async () => {
    const { outcome, invocations, log } = await check(
      Array.from({ length: 3 }, () => now(exit(0, envelope(unsupported)))),
    );
    expect(outcome).toEqual({
      ok: true,
      result: { findings: otherFindings },
      dropped: expect.stringMatching(
        /^Kept the valid findings after the last retry\. Dropped finding 1 \(.*words the spec does not have/,
      ),
    });
    expect(invocations).toHaveLength(3);
    expect(log.map(([call]) => call)).toEqual(["refused", "refused", "noted"]);
  });

  it("stops a call with no reply at the limit, and aborts its signal", async () => {
    const { outcome, invocations } = await check([never]);
    expect(outcome).toMatchObject({
      ok: false,
      failure: {
        code: "timed-out",
        message:
          "The Claude Code command line did not answer within 10 seconds, so the call was stopped.",
      },
    });
    expect(invocations).toHaveLength(1);
    expect(invocations[0]!.signal?.aborted).toBe(true);
  });

  it("limits each call, not the whole check", async () => {
    const { outcome, invocations } = await check([
      after(0.6 * LIMIT_MS, exit(0, envelope(unsupported))),
      after(0.6 * LIMIT_MS, exit(0, envelope(valid))),
    ]);
    expect(outcome).toEqual({ ok: true, result: valid, dropped: null });
    expect(invocations).toHaveLength(2);
    expect(invocations.map(({ signal }) => signal?.aborted)).toEqual([false, false]);
  });

  // Beyond the ticket's table.

  it("still reads timed-out when the runner answers the abort with an outcome of its own", async () => {
    const reportsTheAbort: Reply = ({ signal }) =>
      new Promise((resolve) => {
        signal!.addEventListener("abort", () =>
          resolve({ stdout: "", stderr: "", exitCode: null, spawnError: new Error("aborted") }),
        );
      });
    const { outcome } = await check([reportsTheAbort]);
    expect(outcome).toMatchObject({ ok: false, failure: { code: "timed-out" } });
  });

  it("rejects with the recorder's own error, unwrapped", async () => {
    const diskFull = new Error("disk full");
    const recorder = stubRecorder();
    recorder.recorder.refused = () => Promise.reject(diskFull);
    await expect(check([now(exit(0, envelope(unsupported)))], recorder)).rejects.toBe(diskFull);
  });

  it("carries the call's cost on success and on failure", async () => {
    const ask = (stdout: string) =>
      askOnce(fakeCli([now(exit(0, stdout))]).runCli, aCheckConsistencyRequest(), LIMIT_MS, settings);
    const metrics = { costUsd: 0.25, sessionId: "session-1", toolCalls: { Read: 2 } };
    expect(await ask(envelope(valid))).toMatchObject({
      ok: true,
      turn: { result: valid, conversationId: "session-1" },
      rawOutput: JSON.stringify(valid),
      metrics,
    });
    expect(await ask(envelope({ findings: "none" }))).toMatchObject({
      ok: false,
      failure: {
        rawOutput: '{"findings":"none"}',
        reason: expect.stringMatching(/^Schema mismatch at findings: /),
        metrics,
      },
    });
  });
});
