import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClaudeCliInterviewer } from "../interviewer/claude-cli.js";
import { consistencyFindingsResult } from "../interviewer/fake.js";
import { aCheckConsistencyRequest } from "../interviewer/test-fixtures.js";
import type { ModelCallEnd, ModelCallObserver, ModelCallStart } from "../interviewer/types.js";

function anObserver() {
  const started: ModelCallStart[] = [];
  const ended: ModelCallEnd[] = [];
  const observer: ModelCallObserver = {
    callStarted: (call) => void started.push(call),
    callEnded: (call) => void ended.push(call),
  };
  return { started, ended, observer };
}

describe("the real adapter's checkConsistency", () => {
  it("tells the observer the call's raw output and metrics on success", async () => {
    const result = consistencyFindingsResult();
    const { started, ended, observer } = anObserver();
    const interviewer = createClaudeCliInterviewer({
      runCli: async () => ({
        stdout: JSON.stringify({
          structured_output: result,
          session_id: "session-1",
          is_error: false,
          total_cost_usd: 0.25,
        }),
        stderr: "",
        exitCode: 0,
      }),
      readToolCalls: () => ({ Read: 2 }),
    });

    const turn = await interviewer.checkConsistency(aCheckConsistencyRequest(), observer);

    expect(turn).toEqual({ result, conversationId: "session-1" });
    expect(started).toMatchObject([
      { requestKind: "check-consistency", call: 1, conversation: "new" },
    ]);
    expect(ended).toMatchObject([
      {
        requestKind: "check-consistency",
        outcome: { kind: "success", rawOutput: JSON.stringify(result) },
        metrics: { costUsd: 0.25, sessionId: "session-1", toolCalls: { Read: 2 } },
      },
    ]);
  });

  describe("with a command that hangs", () => {
    let folder: string;
    beforeEach(async () => {
      folder = await mkdtemp(path.join(tmpdir(), "hanging-cli-"));
    });
    afterEach(() => rm(folder, { recursive: true, force: true }));

    it("stops the process at the limit, and reports timed-out", async () => {
      const command = path.join(folder, "hangs");
      const pidFile = path.join(folder, "pid");
      await writeFile(command, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 60\n`);
      await chmod(command, 0o755);
      const { ended, observer } = anObserver();

      await expect(
        createClaudeCliInterviewer({ command, consistencyLimitMs: 1_000 }).checkConsistency(
          aCheckConsistencyRequest(),
          observer,
        ),
      ).rejects.toMatchObject({ name: "InterviewerError", code: "timed-out" });

      expect(ended).toMatchObject([{ outcome: { kind: "error", code: "timed-out" } }]);
      const pid = Number(await readFile(pidFile, "utf8"));
      expect(pid).toBeGreaterThan(0);
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow("ESRCH"));
    });
  });
});
