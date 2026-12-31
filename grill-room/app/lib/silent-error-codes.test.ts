import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as silentErrorCodes from "@/lib/silent-error-codes";

describe("the codes each screen shows in place", () => {
  it.each([
    [
      "SESSION_SILENT_ERROR_CODES",
      [
        "turn-in-progress",
        "turn-working",
        "cli-missing",
        "not-logged-in",
        "rate-limited",
        "timed-out",
        "malformed-output",
        "invalid-proposal",
        "invalid-review",
        "invalid-readiness",
        "failed",
      ],
    ],
    [
      "SPEC_SILENT_ERROR_CODES",
      [
        "turn-in-progress",
        "cli-missing",
        "not-logged-in",
        "rate-limited",
        "timed-out",
        "malformed-output",
        "invalid-spec",
        "failed",
      ],
    ],
    [
      "TICKETS_SILENT_ERROR_CODES",
      [
        "turn-in-progress",
        "cli-missing",
        "not-logged-in",
        "rate-limited",
        "timed-out",
        "malformed-output",
        "invalid-tickets",
        "failed",
      ],
    ],
    [
      "GENERATE_ALL_SILENT_ERROR_CODES",
      [
        "turn-in-progress",
        "cli-missing",
        "not-logged-in",
        "rate-limited",
        "timed-out",
        "malformed-output",
        "invalid-tickets",
        "failed",
      ],
    ],
    [
      "GROUND_BRIEFS_SILENT_ERROR_CODES",
      [
        "turn-in-progress",
        "cli-missing",
        "not-logged-in",
        "rate-limited",
        "timed-out",
        "malformed-output",
        "invalid-brief-grounding",
        "failed",
      ],
    ],
  ] as const)("%s", (name, codes) => {
    expect(silentErrorCodes[name]).toEqual(new Set(codes));
  });
});

describe("each screen imports its own set", () => {
  it.each([
    ["../routes/sessions.$sessionId.tsx", "SESSION_SILENT_ERROR_CODES"],
    ["../components/output/spec-section.tsx", "SPEC_SILENT_ERROR_CODES"],
    ["../components/output/tickets-section.tsx", "TICKETS_SILENT_ERROR_CODES"],
    [
      "../components/output/generate-all-action.tsx",
      "GENERATE_ALL_SILENT_ERROR_CODES",
    ],
    [
      "../components/output/ground-briefs-control.tsx",
      "GROUND_BRIEFS_SILENT_ERROR_CODES",
    ],
  ])("%s", (file, name) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const imported = [
      ...source.matchAll(
        /import\s*\{([^}]*)\}\s*from\s*"@\/lib\/silent-error-codes"/g,
      ),
    ].flatMap(([, names]) =>
      names!
        .split(",")
        .map((each) => each.trim())
        .filter(Boolean),
    );

    expect(imported).toEqual([name]);
    expect(source).toContain(`${name}.has(`);
    expect(source).not.toMatch(/(const|let|var)\s+\w*SILENT_ERROR_CODES/);
    // A set of its own under any other name would list the interviewer's codes.
    expect(source).not.toContain('"cli-missing"');
  });
});
