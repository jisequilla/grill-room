import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  ExploreColumn,
  ExplorePanel,
} from "@/components/workspace/explore-panel";
import type { RoundCard } from "@/lib/decisions";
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

const { clicks, box } = vi.hoisted(() => ({
  clicks: {} as Record<string, (() => void) | undefined>,
  box: {} as { onChange?: (event: { target: { value: string } }) => void },
}));

// A static render runs no handler, so the button and the box record theirs
// and render as they are.
vi.mock("@/components/ui/button", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/components/ui/button")>();
  return {
    ...original,
    Button: (props: ComponentProps<typeof original.Button>) => {
      if (typeof props.children === "string") {
        clicks[props.children] = props.onClick as () => void;
      }
      return <original.Button {...props} />;
    },
  };
});
vi.mock("@/components/ui/textarea", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/components/ui/textarea")>();
  return {
    ...original,
    Textarea: (props: ComponentProps<typeof original.Textarea>) => {
      box.onChange = props.onChange as typeof box.onChange;
      return <original.Textarea {...props} />;
    },
  };
});
vi.mock("@/components/ui/skeleton", () => ({
  Skeleton: () => <div data-testid="skeleton" />,
}));

type Props = ComponentProps<typeof ExplorePanel>;

const TITLE = "Where does the data live?";
const WRITING = "The interviewer is writing…";
const WRITING_SUMMARY = "Writing the summary…";
const UNANSWERED = "The interviewer did not answer.";
const UNREAD = "Could not read the conversation.";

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

const start = { kind: "start", decisionId: "storage" } as const;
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

/** The explored card, as far as the panel reads it. */
const cardWith = (overrides: Partial<RoundCard> = {}) =>
  ({
    id: "storage",
    draft: null,
    preparedAnswer: null,
    pushBackSuggestion: null,
    offeredDecisions: [],
    ...overrides,
  }) as unknown as RoundCard;
const OWN = { id: "storage", title: TITLE };
const OTHER = { id: "tone", title: "How blunt?" };
const DRAFT = {
  answerKind: "own-answer",
  answer: "Postgres",
} as RoundCard["draft"];

const props = (overrides: Partial<Props> = {}): Props => ({
  title: TITLE,
  exploration: ANSWERED,
  outdated: false,
  readFailed: false,
  card: cardWith(),
  openDecision: OWN,
  turnStatus: "idle",
  runningTurnKind: null,
  request: null,
  problem: null,
  draft: "And backups?",
  onDraftChange: () => {},
  onSend: () => {},
  onTryAgain: () => {},
  onFinish: () => {},
  onAddDecision: () => {},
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
  const textarea = /<textarea([^>]*)>/.exec(html);
  const problems = /data-testid="explore-problem"[^>]*>(.*?)(<form|$)/s.exec(
    html,
  );
  const waiting = part(html, "p", "explore-waiting");
  expect(/<h4[^>]*>(.*?)<\/h4>/.exec(html)?.[1]).toBe(TITLE);
  expect(
    /<button[^>]*data-testid="explore-close"[^>]*>/.exec(html)![0],
  ).not.toMatch(/ disabled=/);
  const says = problems
    ? [...problems[1]!.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map((match) =>
        plain(match[1]!),
      )
    : [];
  // The block is there only to say something.
  expect(problems !== null).toBe(says.length > 0);
  return {
    loading: html.includes('data-testid="skeleton"'),
    unread: plain(html).includes(UNREAD),
    conversation: [
      ...html.matchAll(/<li[^>]*><p[^>]*>(.*?)<\/p>(.*?)<\/li>/gs),
    ].map((match) => `${match[1]}: ${plain(match[2]!)}`),
    waiting: waiting === null ? null : plain(waiting),
    says,
    tryAgain: buttonState(html, "Try again"),
    end: buttonState(html, "End without a summary"),
    box: textarea
      ? / disabled=/.test(textarea[1]!)
        ? "disabled"
        : "enabled"
      : "absent",
    send: buttonState(html, "Send"),
    done: buttonState(html, "Done exploring"),
  };
}

const controls = (state: "absent" | "disabled" | "enabled") => ({
  box: state,
  send: state,
  done: state,
});
const quiet = {
  loading: false,
  unread: false,
  waiting: null,
  says: [],
  tryAgain: "absent",
  end: "absent",
};
/** Before the conversation has been read. */
const NOTHING_READ = { ...quiet, conversation: [], ...controls("absent") };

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

  it.each<[string, Partial<Props>, unknown]>([
    ["being read", {}, { ...NOTHING_READ, loading: true }],
    [
      "being read while another kind of turn works",
      working("propose-round"),
      { ...NOTHING_READ, loading: true },
    ],
    [
      "that could not be read",
      { readFailed: true },
      { ...NOTHING_READ, unread: true },
    ],
    ["whose first opening is awaited", { request: start }, X1],
  ])("a conversation %s", (_row, input, expected) => {
    expect(shown({ exploration: undefined, ...input })).toEqual(expected);
  });

  it("a conversation that was read stays when reading it again fails", () => {
    expect(shown({ readFailed: true })).toEqual(X4);
  });

  it("X6: an old failed opening adds nothing to a reply that is owed", () => {
    expect(
      shown({ exploration: OWED, problem: problem("start", FAILED) }),
    ).toEqual(X6);
  });

  it("the turn that is running says what is written, whatever this tab asked for", () => {
    expect(shown({ request: finish, ...working("explore-decision") })).toEqual({
      ...X3,
      waiting: WRITING,
    });
    expect(
      shown({
        request: start,
        ...working("explore-decision"),
      }),
    ).toEqual({ ...X3, waiting: WRITING });
    expect(shown({ request: send, ...working("explore-summary") })).toEqual({
      ...X2,
      waiting: WRITING_SUMMARY,
    });
  });

  it("each control asks for its own thing", () => {
    const asked: unknown[] = [];
    const record =
      (what: string) =>
      (...args: unknown[]) =>
        asked.push([what, ...args]);
    const press = (label: string, overrides: Partial<Props> = {}) => {
      markup(
        <ExplorePanel
          {...props({
            onDraftChange: record("draft"),
            onTryAgain: record("try again"),
            onFinish: record("finish"),
            ...overrides,
          })}
        />,
      );
      clicks[label]!();
    };
    press("Done exploring");
    press("Try again", {
      exploration: null,
      problem: problem("start", FAILED),
    });
    press("Try again", { exploration: OWED });
    press("Try again", { problem: problem("finish", FAILED) });
    clicks["End without a summary"]!();
    box.onChange!({ target: { value: "And cost?" } });
    expect(asked).toEqual([
      ["finish", false],
      ["try again", "start"],
      ["try again", "retry"],
      ["try again", "finish"],
      ["finish", true],
      ["draft", "And cost?"],
    ]);
  });

  it("the box has two lines and a visible label, unless the panel is compact", () => {
    const boxOf = (compact?: boolean) => {
      const html = markup(<ExplorePanel {...props()} compact={compact} />);
      return {
        rows: /<textarea[^>]* rows="(\d+)"/.exec(html)![1],
        hiddenLabel: /<label[^>]*class="[^"]*\bsr-only\b/.test(html),
      };
    };
    expect(boxOf()).toEqual({ rows: "2", hiddenLabel: false });
    expect(boxOf(true)).toEqual({ rows: "1", hiddenLabel: true });
  });

  it("a message that failed before it was saved says so over X4", () => {
    expect(
      shown({
        problem: problem("send", FAILED, { coded: false, unsent: true }),
      }),
    ).toEqual({ ...X4, says: [FAILED] });
  });

  it("a failure is gone once what it was about arrived anyway", () => {
    expect(shown({ problem: problem("send", FAILED) })).toEqual(X4);
    expect(shown({ problem: problem("start", FAILED) })).toEqual(X4);
  });

  const DONE = exploration([["interviewer", "Compared."]], { state: "done" });
  const reading = { exploration: DONE, openDecision: null };
  const G1 = { ...X4, done: "absent" };
  const G2 = { ...X4, ...controls("absent") };

  it.each<[string, Partial<Props>, unknown]>([
    ["G1", {}, G1],
    ["G1, read before the panel was opened", { outdated: true }, G1],
    ["G2: the card has a draft", { card: cardWith({ draft: DRAFT }) }, G2],
    ["G2: another exploration is open", { openDecision: OTHER }, G2],
    ["G2: another kind of turn is working", working("propose-round"), G2],
    [
      "G2: another card's reply is being written",
      working("explore-decision"),
      G2,
    ],
    [
      "G2: another card's summary is being written",
      working("explore-summary"),
      G2,
    ],
    ["G2: the session failed", { turnStatus: "failed" }, G2],
    ["G2: the card is not in the open round", { card: null }, G2],
    ["G3: a message is being sent", { request: send }, X2],
    [
      "G4: the exploration could not be opened again",
      { problem: refusal("send") },
      { ...G1, says: [REFUSED] },
    ],
    [
      "G4: the connection was lost",
      { problem: problem("send", FAILED, { coded: false, unsent: true }) },
      { ...G1, says: [FAILED] },
    ],
    [
      "G4, then G2",
      { problem: refusal("send"), openDecision: OTHER },
      { ...G2, says: [REFUSED] },
    ],
  ])("a finished conversation, %s", (_row, input, expected) => {
    expect(shown({ ...reading, ...input })).toEqual(expected);
  });

  it.each<[string, Partial<Props>, unknown]>([
    ["with nothing else going on", {}, X8],
    ["while another card's turn runs", working("explore-decision"), X8],
    ["once its message is being sent", { request: send }, X2],
  ])(
    "G11: one last read as open has its controls disabled %s",
    (_row, input, expected) => {
      expect(shown({ outdated: true, ...input })).toEqual(expected);
    },
  );

  /** The offers, each by its test id and text. */
  function offers(overrides: Partial<Props>) {
    const html = markup(<ExplorePanel {...props(overrides)} />);
    return [
      ...html.matchAll(
        /data-testid="(panel-[a-z-]+|offered-decision)"[^>]*>(.*?)<\/div>/gs,
      ),
    ].map((match) => [match[1], plain(match[2]!)]);
  }
  const PREPARED = { preparedAnswer: { choice: 1, text: "Postgres" } };
  const PUSH_BACK = { pushBackSuggestion: { reason: "Hosting decides it." } };
  const DECISIONS = {
    offeredDecisions: [
      { title: "Who backs up?", body: "Nightly, or none." },
      { title: "Who pays?", body: " " },
    ],
  };
  const ALL = cardWith({ ...PREPARED, ...PUSH_BACK, ...DECISIONS });
  const F1 = [
    "panel-prepared-answer",
    "Answer the interviewer preparedPostgresConfirm it on the card.",
  ];
  const F2 = [
    "panel-push-back-suggestion",
    "The interviewer suggests pushing backHosting decides it.Confirm it on the card.",
  ];
  const F3 = [
    [
      "offered-decision",
      "Belongs in a decision of its ownWho backs up?Nightly, or none.Add to the tree…",
    ],
    [
      "offered-decision",
      "Belongs in a decision of its ownWho pays?Add to the tree…",
    ],
  ];

  it("F1: the prepared answer, to confirm on the card", () => {
    expect(offers({ card: cardWith(PREPARED) })).toEqual([F1]);
  });

  it("F2: the push-back suggestion, to confirm on the card", () => {
    expect(offers({ card: cardWith(PUSH_BACK) })).toEqual([F2]);
  });

  it("F3: each offered decision, in order, with its button", () => {
    expect(offers({ card: cardWith(DECISIONS) })).toEqual(F3);
  });

  it("F1-F3: after the last message", () => {
    const html = markup(<ExplorePanel {...props({ card: ALL })} />);
    expect(html.indexOf("panel-prepared-answer")).toBeGreaterThan(
      html.indexOf("Compared."),
    );
    expect(offers({ card: ALL })).toEqual([F1, F2, ...F3]);
  });

  it("F3: an answered card, its conversation finished, still offers decisions", () => {
    const card = { ...ALL, draft: DRAFT } as RoundCard;
    expect(offers({ ...reading, card })).toEqual(F3);
  });

  it.each<[string, Partial<Props>]>([
    [
      "a reply is awaited",
      { exploration: OWED, ...working("explore-decision") },
    ],
    ["a summary is awaited", { request: finish }],
    ["a message is being sent", { request: send }],
    ["the last message has no answer", { exploration: OWED }],
    [
      "the last message has no answer and another kind of turn works",
      { exploration: OWED, ...working("propose-round") },
    ],
    ["the card is not in the open round", { card: null }],
    ["the conversation has not been read", { exploration: undefined }],
  ])("F6: no offers when %s", (_row, input) => {
    expect(offers({ card: ALL, ...input })).toEqual([]);
  });

  it("F4: the button hands over the decision it is about", () => {
    const onAddDecision = vi.fn();
    markup(<ExplorePanel {...props({ card: ALL, onAddDecision })} />);
    expect(onAddDecision).not.toHaveBeenCalled();
    // The last one rendered is the last one offered.
    clicks["Add to the tree…"]!();
    expect(onAddDecision.mock.calls).toEqual([[DECISIONS.offeredDecisions[1]]]);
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
    expect(html).toMatch(
      new RegExp(`<label[^>]*for="${id}"[^>]*>Your message<`),
    );
    expect(html).toContain(">And backups?</textarea>");
  });

  it("messages are read as Markdown", () => {
    const html = markup(
      <ExplorePanel
        {...props({
          exploration: exploration([["interviewer", "**Postgres**"]]),
        })}
      />,
    );
    expect(html).toMatch(/<strong[^>]*>Postgres<\/strong>/);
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
    expect(html).toMatch(
      /<button[^>]*aria-expanded="false"[^>]*data-testid="tree-tab"/,
    );
  });

  it("L2: the tree between the panel and its tab", () => {
    const html = column(true);
    expect(html).toMatch(
      /<button[^>]*aria-expanded="true"[^>]*data-testid="tree-tab"/,
    );
    const order = ['"explore-panel"', "THE TREE", '"tree-tab"'].map((mark) =>
      html.indexOf(mark),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
  });
});
