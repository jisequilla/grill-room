import { describe, expect, it } from "vitest";

import createSession from "../actions/create-session.js";
import { useTestDatabase } from "../test/db.js";
import { expectFailure, sessionRow } from "../test/exploration.js";
import { findLatestTurn } from "./turn-records.js";
import { portAnswerKind, runTurn, TurnRejected } from "./turn.js";

describe("portAnswerKind", () => {
  it("spells a dispositioned row as its target", () => {
    const dispositioned = (
      dispositionTarget: "out-of-scope" | "open-question" | "builders-call",
    ) => portAnswerKind({ answerKind: "dispositioned", dispositionTarget });

    expect(dispositioned("out-of-scope")).toBe("out-of-scope");
    expect(dispositioned("open-question")).toBe("open-question");
    expect(dispositioned("builders-call")).toBe("builders-call");
  });
});

describe("runTurn's onFailure", () => {
  useTestDatabase();

  /** A turn that is refused, and what it leaves behind. */
  async function aFailedTurn(onFailure?: "failed" | "idle") {
    const session = await createSession.run({
      title: "Grill Room",
      idea: "An idea.",
    });
    await expectFailure(
      runTurn({
        sessionId: session.id,
        failedMessage: "The turn failed.",
        record: { turnKind: "propose-round", model: "fable" },
        onFailure,
        take: async () => {
          throw new TurnRejected("too-odd", "The answer was too odd.");
        },
      }),
      "too-odd",
      400,
      "The answer was too odd.",
    );
    const { turnStatus, turnErrorCode, turnErrorMessage } = await sessionRow(
      session.id,
    );
    const record = await findLatestTurn({
      sessionId: session.id,
      turnKind: "propose-round",
    });
    return {
      session: { turnStatus, turnErrorCode, turnErrorMessage },
      outcome: record!.outcome,
    };
  }

  it("T2: idle leaves the session idle with no error, and the record with the code", async () => {
    expect(await aFailedTurn("idle")).toEqual({
      session: {
        turnStatus: "idle",
        turnErrorCode: null,
        turnErrorMessage: null,
      },
      outcome: "too-odd",
    });
  });

  it("T3: a caller that does not ask for it leaves the session failed with its error", async () => {
    expect(await aFailedTurn()).toEqual({
      session: {
        turnStatus: "failed",
        turnErrorCode: "too-odd",
        turnErrorMessage: "The answer was too odd.",
      },
      outcome: "too-odd",
    });
  });
});
