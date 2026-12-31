import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { repoPath } from "../../test/repo-root.js";
import {
  APP_ADDENDUM,
  DOCS_FOLDER_ADDENDUM,
  GRILLING_SKILL_FILE,
  interviewerInstructions,
  loadGrillingSkill,
  loadSpecTemplate,
} from "./instructions.js";
import {
  buildPrompt,
  READINESS_OVERRIDE_SENTENCE,
  SUMMARY_MAX_BULLETS,
  SUMMARY_MIN_BULLETS,
} from "./prompt.js";
import {
  aFindSupersededRequest,
  aProposeRoundRequest,
  aSynthesizeSpecRequest,
} from "./test-fixtures.js";

/** The upstream skills, as installed at the repository root. */
const REPO_GRILLING_SKILL = repoPath(".claude/skills/grilling/SKILL.md");
const REPO_TO_SPEC_SKILL = repoPath(".claude/skills/to-spec/SKILL.md");

describe("the installed instruction copies", () => {
  it("keeps the grilling skill byte-identical to the repository's own", () => {
    expect(readFileSync(GRILLING_SKILL_FILE)).toEqual(
      readFileSync(REPO_GRILLING_SKILL),
    );
  });

  it("keeps the spec template byte-identical to the to-spec skill's block", () => {
    const upstream = readFileSync(REPO_TO_SPEC_SKILL, "utf8");
    const start = upstream.indexOf("<spec-template>");
    const end =
      upstream.indexOf("</spec-template>") + "</spec-template>".length;

    expect(start).toBeGreaterThan(-1);
    expect(loadSpecTemplate().trimEnd()).toBe(upstream.slice(start, end));
  });
});

describe("the interviewer's instructions", () => {
  it("carries the skill text verbatim, then the app addendum", () => {
    const instructions = interviewerInstructions();

    expect(instructions).toContain(loadGrillingSkill().trimEnd());
    expect(instructions).toContain(APP_ADDENDUM);
    expect(instructions.indexOf(APP_ADDENDUM)).toBeGreaterThan(
      instructions.indexOf("design tree"),
    );
  });

  it("tells the interviewer the six things the skill cannot know", () => {
    expect(APP_ADDENDUM).toContain("structured");
    expect(APP_ADDENDUM).toContain("Fact-finding is unavailable");
    expect(APP_ADDENDUM).toContain("dependsOn");
    expect(APP_ADDENDUM).toContain("still open");
    expect(APP_ADDENDUM).toContain("recommendedChoice");
    expect(APP_ADDENDUM).toContain("is not a supersession");
  });

  it("forbids inventing an answer no settled decision carries", () => {
    expect(APP_ADDENDUM).toContain("no settled decision carries");
  });

  it("asks for a rationale of equal weight on every choice", () => {
    expect(APP_ADDENDUM).toContain("rationale");
    expect(APP_ADDENDUM).toContain("same weight");
  });

  it("the addendum asks for the give-up line", () => {
    const flat = (s: string) => s.replace(/\s+/g, " ");
    const expected =
      '`giveUp` names what the recommended choice gives up: the cost of picking it over the best alternative. When it is at least as good as every alternative on every count, say so plainly ("Gives up nothing: it beats every alternative on every count") instead of inventing a weakness. A recommendation without a `giveUp`, whether it is a `recommendedChoice` or `recommendedAnswer` text, is refused and you are asked again.';
    expect(flat(APP_ADDENDUM)).toContain(flat(expected));
  });

  it("says nothing about a docs folder when the session has none", () => {
    expect(interviewerInstructions()).not.toContain(DOCS_FOLDER_ADDENDUM);
    expect(interviewerInstructions({ docsFolder: null })).not.toContain(
      DOCS_FOLDER_ADDENDUM,
    );
  });

  it("appends the docs-folder addendum after the app addendum when there is one", () => {
    const instructions = interviewerInstructions({ docsFolder: "/docs" });

    expect(instructions).toContain(loadGrillingSkill().trimEnd());
    expect(instructions.indexOf(DOCS_FOLDER_ADDENDUM)).toBeGreaterThan(
      instructions.indexOf(APP_ADDENDUM),
    );
  });
});

describe("the docs-folder addendum", () => {
  it("asks the interviewer to read what the folder already records", () => {
    expect(DOCS_FOLDER_ADDENDUM).toContain("CONTEXT.md");
    expect(DOCS_FOLDER_ADDENDUM).toContain("README");
    expect(DOCS_FOLDER_ADDENDUM).toContain("docs/adr/");
  });

  it("keeps a finding a recommendation, so the decision stays the user's", () => {
    expect(DOCS_FOLDER_ADDENDUM).toContain("ask the question anyway");
    expect(DOCS_FOLDER_ADDENDUM).toContain("recommendedAnswer");
    expect(DOCS_FOLDER_ADDENDUM).toContain("cite the file");
  });

  it("forbids writing, reading elsewhere, and pasting secrets into a question", () => {
    expect(DOCS_FOLDER_ADDENDUM).toContain("Never modify anything");
    expect(DOCS_FOLDER_ADDENDUM).toContain("Never read outside the folder");
    expect(DOCS_FOLDER_ADDENDUM).toContain("never quote a secret");
  });
});

describe("the synthesize-spec prompt", () => {
  it("asks for a Summary first, in plain bullets", () => {
    const prompt = buildPrompt(aSynthesizeSpecRequest());

    expect(prompt).toContain(
      "One addition this app makes to the template: the spec opens with a `## Summary` section, which the template does not have, followed by the template's sections in the template's order.",
    );
    expect(prompt).toContain(
      `- The \`## Summary\` section holds ${SUMMARY_MIN_BULLETS} to ${SUMMARY_MAX_BULLETS} top-level \`- \` bullets, in plain words a non-technical owner can read: who can do what, the platform, the payment or money model if there is one, and what is out of scope. No headings, no nested bullets, no file paths and no code inside it.`,
    );
    expect(prompt).toContain("starting at the `## Summary` heading");
    expect(prompt).toContain(loadSpecTemplate().trimEnd());
  });

  it("says nothing about readiness without an override", () => {
    const absent = buildPrompt(aSynthesizeSpecRequest());
    const none = buildPrompt(
      aSynthesizeSpecRequest({ readinessOverride: null }),
    );

    expect(absent).not.toContain(READINESS_OVERRIDE_SENTENCE);
    expect(none).not.toContain(READINESS_OVERRIDE_SENTENCE);
    expect(none).toBe(absent);
  });

  it("asks Further Notes for the sentence and what readiness found missing, after the open questions", () => {
    const prompt = buildPrompt(
      aSynthesizeSpecRequest({
        openQuestions: ["Which auth provider?"],
        readinessOverride: { missing: ["A buildable objective", "A user"] },
      }),
    );

    expect(prompt).toContain(
      [
        "- These were kept as named open questions; they belong in Further Notes:",
        "",
        "- Which auth provider?",
        "",
        `- Further Notes must include this sentence exactly: "${READINESS_OVERRIDE_SENTENCE}"`,
        "Follow it with what readiness found missing, one `- ` bullet each:",
        "",
        "- A buildable objective",
        "- A user",
        "",
        "Return the whole spec as markdown",
      ].join("\n"),
    );
  });

  it("asks for the sentence alone when readiness found nothing missing", () => {
    const prompt = buildPrompt(
      aSynthesizeSpecRequest({ readinessOverride: { missing: [] } }),
    );

    expect(prompt).toContain(
      `- Further Notes must include this sentence exactly: "${READINESS_OVERRIDE_SENTENCE}"\n\nReturn the whole spec`,
    );
  });
});

describe("the prompt for a turn", () => {
  it("opens with the full instructions and states the idea and the tree", () => {
    const prompt = buildPrompt(
      aProposeRoundRequest({
        context: {
          ...aProposeRoundRequest().context,
          idea: "An app that grills me",
          decisions: [
            {
              key: "shape",
              title: "What shape?",
              body: "Body.",
              choices: [
                { label: "a", rationale: "Cheap, and it leaks." },
                { label: "b", rationale: "Costlier, and it holds." },
              ],
              recommendedChoice: 1,
              recommendedAnswer: "b",
              dependsOn: [],
              state: "settled",
              answer: { kind: "own-answer", text: "b, but narrower" },
              previousAnswers: [],
              introducedBy: "interviewer",
              repo: null,
            },
          ],
        },
      }),
    );

    expect(prompt).toContain(loadGrillingSkill().trimEnd());
    expect(prompt).toContain("An app that grills me");
    expect(prompt).toContain("[shape] (settled, added by interviewer)");
    expect(prompt).toContain("answer (own-answer): b, but narrower");
    expect(prompt).toContain("propose the next round");
  });

  it("shows each choice with its rationale, and marks the recommended one", () => {
    const prompt = buildPrompt(
      aProposeRoundRequest({
        context: {
          ...aProposeRoundRequest().context,
          decisions: [
            {
              key: "shape",
              title: "What shape?",
              body: "Body.",
              choices: [
                { label: "A page", rationale: "One scroll, no navigation." },
                {
                  label: "A workspace",
                  rationale: "Three columns, more layout.",
                },
              ],
              recommendedChoice: 1,
              recommendedAnswer:
                "A workspace, for the tree beside the question.",
              dependsOn: [],
              state: "frontier",
              answer: null,
              previousAnswers: [],
              introducedBy: "interviewer",
              repo: null,
            },
          ],
        },
      }),
    );

    expect(prompt).toContain("0. A page — One scroll, no navigation.");
    expect(prompt).toContain(
      "1. A workspace (you recommended this one) — Three columns, more layout.",
    );
  });

  it("never starts with a dash, which the command line reads as an option", () => {
    // The grilling skill opens with `---`. A prompt that begins with it is
    // rejected as an unknown option before the turn starts.
    for (const request of [aProposeRoundRequest(), aSynthesizeSpecRequest()]) {
      expect(buildPrompt(request).startsWith("-")).toBe(false);
      expect(buildPrompt(request, { primed: true }).startsWith("-")).toBe(
        false,
      );
    }
  });

  it("explains itself when the conversation had to be restarted", () => {
    const request = aProposeRoundRequest();

    expect(buildPrompt(request, { primed: true })).toContain(
      "could not be resumed",
    );
    expect(buildPrompt(request)).not.toContain("could not be resumed");
  });

  it("names the loose ends to judge when looking for superseded ones", () => {
    const prompt = buildPrompt(
      aFindSupersededRequest({ looseEndKeys: ["storage", "hosting"] }),
    );

    expect(prompt).toContain("Loose ends to judge: storage, hosting");
    expect(prompt).toContain("Be conservative");
  });

  it("carries the spec template verbatim when synthesizing a spec", () => {
    const prompt = buildPrompt(
      aSynthesizeSpecRequest({
        outOfScope: ["Multiple users"],
        openQuestions: ["Which export layout wins"],
      }),
    );

    expect(prompt).toContain(loadSpecTemplate().trimEnd());
    expect(prompt).toContain("Multiple users");
    expect(prompt).toContain("Which export layout wins");
  });

  it("names the docs folder in the session block, and omits it without one", () => {
    const base = aProposeRoundRequest();

    expect(
      buildPrompt(
        aProposeRoundRequest({
          context: { ...base.context, docsFolder: "/Users/someone/project" },
        }),
      ),
    ).toContain(
      "Docs folder (your working directory, read only): /Users/someone/project",
    );
    expect(buildPrompt(base)).not.toContain("Docs folder");
  });

  it("passes the app's rejection reason back to the interviewer", () => {
    const prompt = buildPrompt(
      aProposeRoundRequest({
        rejectionReason: "q3 depends on q2, which is still open.",
      }),
    );

    expect(prompt).toContain("q3 depends on q2, which is still open.");
  });
});
