import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ExploreColumn, ExplorePanel } from "@/components/workspace/explore-panel";
import type { Exploration, ExplorationProblem } from "@/lib/exploration";

vi.mock("@agent-native/core/client/i18n", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@agent-native/core/client/i18n")>();
  const { default: messages } = await import("@/i18n/en-US");
  return {
    ...original,
    useT: () =>
      ((key: string, values: Record<string, unknown> = {}) =>
        (messages.workspace as Record<string, string>)[
          key.slice("workspace.".length)
        ]!.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
          String(values[name]),
        )) as ReturnType<typeof original.useT>,
  };
});

type Props = ComponentProps<typeof ExplorePanel>;

const TITLE = "Where does the data live?";
const WRITING = "The interviewer is writing…";
const WRITING_SUMMARY = "Writing the summary…";
const UNANSWERED = "The interviewer did not answer.";

const exploration = (
  messages: ["owner" | "interviewer", string][],
  overrides: Partial<NonNullable<Exploration>> = {},
): NonNullable<Exploration> => ({
  id: "e1",
  state: "open",
  summary: null,
  messages: messages.map(([author, text], seq) => ({
    seq,
    author,
    text,
    createdAt: "2026-01-01T00:00:00.000Z",
  })),
  replyOwed: messages[messages.length - 1]?.[0] === "owner",
  ...overrides,
});

const ANSWERED = exploration([["interviewer", "Compared."]]);
const OWED = exploration([
  ["interviewer", "Compared."],
  ["owner", "Why?"],
]);
const COMPARED = ["Interviewer: Compared."];
const ASKED = ["Interviewer: Compared.", "You: Why?"];

const problem = (
  during: ExplorationProblem["during"],
  message: string,
  overrides: Partial<ExplorationProblem> = {},
): ExplorationProblem => ({
  decisionId: "storage",
  during,
  refused: false,
  coded: true,
  unsent: false,
  message,
  ...overrides,
});
const FAILED = "Rate limited.";
const REFUSED = "The interviewer is working on this session.";
const refusal = (during: ExplorationProblem["during"]) =>
  problem(during, REFUSED, { refused: true, unsent: during === "send" });

const start = { kind: "start", decisionId: "storage", first: true } as const;
const send = {
  kind: "send",
  decisionId: "storage",
  text: "Why?",
  after: 1,
} as const;
const retry = { kind: "retry", decisionId: "storage" } as const;
const finish = {
  kind: "finish",
  decisionId: "storage",
  withoutSummary: false,
} as const;

const props = (overrides: Partial<Props> = {}): Props => ({
  title: TITLE,
  exploration: ANSWERED,
  readFailed: false,
  turnStatus: "idle",
  runningTurnKind: null,
  request: null,
  problem: null,
  draft: "And backups?",
  onDraftChange: () => {},
  onSend: () => {},
  onTryAgain: () => {},
  onFinish: () => {},
  onClose: () => {},
  ...overrides,
});

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"');

const markup = (node: ReactNode) => renderToStaticMarkup(node);

function part(html: string, tag: string, testId: string): string | null {
  const match = new RegExp(
    `<${tag}[^>]*data-testid="${testId}"[^>]*>(.*?)</${tag}>`,
    "s",
  ).exec(html);
  return match ? match[1]! : null;
}

/** "enabled", "disabled" or "absent" for the button with that text. */
function buttonState(html: string, label: string) {
  const found = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)].filter(
    (match) => plain(match[2]!) === label,
  );
  if (found.length === 0) return "absent";
  expect(found).toHaveLength(1);
  return / disabled=/.test(found[0]![1]!) ? "disabled" : "enabled";
}

/** Everything the owner reads in the panel and can press, state by state. */
function shown(overrides: Partial<Props>) {
  const html = markup(<ExplorePanel {...props(overrides)} />);
  const box = /<textarea([^>]*)>/.exec(html);
  const problems = /data-testid="explore-problem"[^>]*>(.*?)(<form|$)/s.exec(html);
  const waiting = part(html, "p", "explore-waiting");
  expect(/<h4[^>]*>(.*?)<\/h4>/.exec(html)?.[1]).toBe(TITLE);
  expect(/<button[^>]*data-testid="explore-close"[^>]*>/.exec(html)![0]).not.toMatch(
    / disabled=/,
  );
  return {
    conversation: [
      ...html.matchAll(/<li[^>]*><p[^>]*>(.*?)<\/p>(.*?)<\/li>/gs),
    ].map((match) => `${match[1]}: ${plain(match[2]!)}`),
    waiting: waiting === null ? null : plain(waiting),
    says: problems
      ? [...problems[1]!.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map((match) =>
          plain(match[1]!),
        )
      : [],
    tryAgain: buttonState(html, "Try again"),
    end: buttonState(html, "End without a summary"),
    box: box ? (/ disabled=/.test(box[1]!) ? "disabled" : "enabled") : "absent",
    send: buttonState(html, "Send"),
    done: buttonState(html, "Done exploring"),
  };
}

const controls = (state: "absent" | "disabled" | "enabled") => ({
  box: state,
  send: state,
  done: state,
});
const quiet = { waiting: null, says: [], tryAgain: "absent", end: "absent" };

const X1 = {
  ...quiet,
  conversation: [],
  waiting: WRITING,
  ...controls("absent"),
};
const X2 = {
  ...quiet,
  conversation: ASKED,
  waiting: WRITING,
  ...controls("disabled"),
};
const X3 = {
  ...quiet,
  conversation: COMPARED,
  waiting: WRITING_SUMMARY,
  ...controls("disabled"),
};
const X4 = { ...quiet, conversation: COMPARED, ...controls("enabled") };
const X5 = {
  ...quiet,
  conversation: [],
  says: [FAILED],
  tryAgain: "enabled",
  ...controls("absent"),
};
const X6 = {
  ...quiet,
  conversation: ASKED,
  says: [UNANSWERED],
  tryAgain: "enabled",
  ...controls("enabled"),
};
const X7 = {
  ...quiet,
  conversation: COMPARED,
  says: [FAILED],
  tryAgain: "enabled",
  end: "enabled",
  ...controls("enabled"),
};
const X8 = { ...quiet, conversation: COMPARED, ...controls("disabled") };

const working = (runningTurnKind: string | null) =>
  ({ turnStatus: "working", runningTurnKind }) as const;

describe("ExplorePanel", () => {
  it.each<[string, Partial<Props>, unknown]>([
    [
      "X1: this tab asked, and the round does not say so yet",
      { exploration: null, request: start },
      X1,
    ],
    [
      "X1: nothing has been read yet",
      { exploration: undefined, request: start },
      X1,
    ],
    [
      "X1: the round says so",
      { exploration: null, ...working("explore-decision") },
      X1,
    ],
    ["X2: this tab's message, not saved yet", { request: send }, X2],
    [
      "X2: this tab's message, saved meanwhile",
      { exploration: OWED, request: send, ...working("explore-decision") },
      X2,
    ],
    [
      "X2: a reply awaited after a reload",
      { exploration: OWED, ...working("explore-decision") },
      X2,
    ],
    ["X3: this tab asked", { request: finish }, X3],
    ["X3: after a reload", working("explore-summary"), X3],
    ["X4", {}, X4],
    ["X5", { exploration: null, problem: problem("start", FAILED) }, X5],
    ["X6: after a reload", { exploration: OWED }, X6],
    [
      "X6: a reply that failed in this tab",
      { exploration: OWED, problem: problem("send", FAILED) },
      { ...X6, says: [UNANSWERED, FAILED] },
    ],
    [
      "X6: a retry that failed in this tab",
      { exploration: OWED, problem: problem("retry", FAILED) },
      { ...X6, says: [UNANSWERED, FAILED] },
    ],
    ["X7", { problem: problem("finish", FAILED) }, X7],
    [
      "X7: a lost connection offers Try again only",
      { problem: problem("finish", FAILED, { coded: false }) },
      { ...X7, end: "absent" },
    ],
    ["X8: another kind of turn", working("propose-round"), X8],
    ["X8: a turn of no known kind", working(null), X8],
    ["X8: a failed session", { turnStatus: "failed" }, X8],
  ])("%s", (_row, input, expected) => {
    expect(shown(input)).toEqual(expected);
  });

  it.each<[string, Partial<Props>, unknown]>([
    [
      "owed, on a failed session: X8",
      { exploration: OWED, turnStatus: "failed" },
      { ...X8, conversation: ASKED },
    ],
    [
      "owed, with this tab's retry pending: X2",
      { exploration: OWED, request: retry },
      X2,
    ],
    [
      "owed, and the summary failed: X7",
      { exploration: OWED, problem: problem("finish", FAILED) },
      { ...X7, conversation: ASKED },
    ],
    [
      "a pending request while another kind of turn works: X8",
      { exploration: OWED, request: retry, ...working("propose-round") },
      { ...X8, conversation: ASKED },
    ],
    [
      "the opening failed, on a failed session: X8",
      {
        exploration: null,
        problem: problem("start", FAILED),
        turnStatus: "failed",
      },
      { ...X8, conversation: [] },
    ],
    [
      "the summary failed, on a failed session: X8",
      { problem: problem("finish", FAILED), turnStatus: "failed" },
      X8,
    ],
  ])("order: %s", (_row, input, expected) => {
    expect(shown(input)).toEqual(expected);
  });

  it.each<[string, Partial<Props>, unknown]>([
    ["X4", { problem: refusal("send") }, { ...X4, says: [REFUSED] }],
    [
      "X4, of a summary: no way out of its own",
      { problem: refusal("finish") },
      { ...X4, says: [REFUSED] },
    ],
    [
      "X6",
      { exploration: OWED, problem: refusal("retry") },
      { ...X6, says: [UNANSWERED, REFUSED] },
    ],
    [
      "X8",
      { problem: refusal("send"), ...working("propose-round") },
      { ...X8, says: [REFUSED] },
    ],
    [
      "nothing, for a first opening",
      { exploration: null, problem: refusal("start") },
      { ...X5, says: [REFUSED], tryAgain: "absent" },
    ],
    [
      "nothing, for a first opening refused by a turn still working",
      {
        exploration: null,
        problem: refusal("start"),
        ...working("propose-round"),
      },
      { ...X5, says: [REFUSED], tryAgain: "absent" },
    ],
  ])("a refusal's message is added to %s", (_row, input, expected) => {
    expect(shown(input)).toEqual(expected);
  });

  it("a message that failed before it was saved says so over X4", () => {
    expect(
      shown({ problem: problem("send", FAILED, { coded: false, unsent: true }) }),
    ).toEqual({ ...X4, says: [FAILED] });
  });

  it("a failure is gone once what it was about arrived anyway", () => {
    expect(shown({ problem: problem("send", FAILED) })).toEqual(X4);
    expect(shown({ problem: problem("start", FAILED) })).toEqual(X4);
  });

  it("opening a finished exploration again waits for nothing the interviewer writes", () => {
    const done = exploration([["interviewer", "Compared."]], { state: "done" });
    expect(
      shown({ exploration: done, request: { ...start, first: false } }),
    ).toEqual(X8);
    expect(
      shown({ exploration: done, problem: problem("start", FAILED) }),
    ).toEqual({ ...X5, conversation: COMPARED });
    expect(shown({ exploration: done, problem: refusal("start") })).toEqual({
      ...X8,
      says: [REFUSED],
      ...controls("absent"),
    });
  });

  it("ending without a summary does not say one is being written", () => {
    expect(shown({ request: { ...finish, withoutSummary: true } })).toEqual(X8);
  });

  it.each(["", "  \n"])("Send is disabled with only %j in the box", (draft) => {
    expect(shown({ draft })).toEqual({ ...X4, send: "disabled" });
  });

  it("the conversation is a live list and the box has a label", () => {
    const html = markup(<ExplorePanel {...props()} />);
    expect(html).toMatch(/<ol[^>]*aria-live="polite"/);
    const id = /<textarea[^>]* id="([^"]*)"/.exec(html)![1]!;
    expect(html).toMatch(new RegExp(`<label[^>]*for="${id}"[^>]*>Your message<`));
    expect(html).toContain(">And backups?</textarea>");
  });

  it("messages are read as Markdown", () => {
    const html = markup(
      <ExplorePanel
        {...props({ exploration: exploration([["interviewer", "**Postgres**"]]) })}
      />,
    );
    expect(html).toMatch(/<strong[^>]*>Postgres<\/strong>/);
  });

  it("says so when the conversation cannot be read", () => {
    const html = markup(
      <ExplorePanel {...props({ exploration: undefined, readFailed: true })} />,
    );
    expect(plain(html)).toContain("Could not read the conversation.");
  });
});

describe("ExploreColumn", () => {
  const column = (treeOpen: boolean) =>
    markup(
      <ExploreColumn
        decisionId="storage"
        panel={props()}
        tree={<div>THE TREE</div>}
        settled={0}
        total={2}
        treeOpen={treeOpen}
        onToggleTree={() => {}}
      />,
    );

  it("L1: the panel over a tab that counts what is settled, and no tree", () => {
    const html = column(false);
    expect(plain(/<h3[^>]*>(.*?)<\/h3>/.exec(html)![1]!)).toBe("Exploring");
    expect(html).toContain('data-testid="explore-panel"');
    expect(html).not.toContain("THE TREE");
    expect(plain(part(html, "button", "tree-tab")!)).toBe(
      "Design tree0 of 2 settled",
    );
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*data-testid="tree-tab"/);
  });

  it("L2: the tree between the panel and its tab", () => {
    const html = column(true);
    expect(html).toMatch(/<button[^>]*aria-expanded="true"[^>]*data-testid="tree-tab"/);
    const order = ['"explore-panel"', "THE TREE", '"tree-tab"'].map((mark) =>
      html.indexOf(mark),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
  });
});
