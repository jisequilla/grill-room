import { useT } from "@agent-native/core/client/i18n";
import { ATTENTION_LEVEL_NAMES } from "@shared/attention-level";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { BatchProgressPanel } from "@/components/workspace/batch/batch-progress-panel";
import {
  ConfirmedPanel,
  DoneProposedPanel,
} from "@/components/workspace/done-panel";
import { ReviewDigestPanel } from "@/components/workspace/review-digest";
import { RoundCard } from "@/components/workspace/round-card";
import { RoundNudge } from "@/components/workspace/round-nudge";
import type { Turn } from "@/components/workspace/turn-attempt-log";
import {
  NextRoundPanel,
  StartInterviewPanel,
  TurnFailedPanel,
  TurnWorkingPanel,
} from "@/components/workspace/turn-panels";
import type { TreeDecision } from "@/lib/decisions";
import {
  cardExploration,
  isExplorationBusy,
  isExploringTurn,
  submitHold,
  type ExplorationRequest,
  type OpenHow,
  type SubmitHold,
} from "@/lib/exploration";
import { roundCardAnchorId } from "@/lib/review-digest";
import { summarizeRound, type RoundSummary } from "@/lib/round-summary";

type RoundResult = AgentNativeActionRegistry["get-current-round"]["result"];
type Card = NonNullable<RoundResult["round"]>["decisions"][number];

const LOOSE_END_DRAFT_KINDS: readonly string[] = [
  "unknown",
  "pushed-back",
  "deferred",
  "prototype-flagged",
];

/**
 * Answered, answered-but-still-open, and unanswered, so the footer says at a
 * glance what a submit would actually settle.
 */
function dotColour(draft: Card["draft"]): string {
  if (!draft) return "bg-muted-foreground/25";
  return LOOSE_END_DRAFT_KINDS.includes(draft.answerKind)
    ? "bg-owed"
    : "bg-settled";
}

/** "4 need you: 1 Think it through, 3 Confirm · 2 Quick look" */
function roundSummaryText(
  { needYou, levels, quickLook }: RoundSummary,
  t: ReturnType<typeof useT>,
): string {
  const parts: string[] = [];
  if (needYou > 0) {
    const listed = levels
      .map(({ level, count }) => `${count} ${ATTENTION_LEVEL_NAMES[level]}`)
      .join(", ");
    parts.push(
      `${t("workspace.roundSummaryNeedYou", { count: needYou })}: ${listed}`,
    );
  }
  if (quickLook > 0) {
    parts.push(`${quickLook} ${ATTENTION_LEVEL_NAMES["quick-look"]}`);
  }
  return parts.join(" · ");
}

/** What the submit bar says about an exploration that holds the round, if anything. */
function submitHoldText(
  hold: SubmitHold | null,
  t: ReturnType<typeof useT>,
): string | null {
  switch (hold?.reason) {
    case "finish":
      return t("workspace.submitBlocked", { title: hold.title });
    case "opening":
      return t("workspace.submitBlockedOpening");
    default:
      return null;
  }
}

/** What the round needs to know of the workspace's exploration, and how its cards act on it. */
export interface RoundExploration {
  /** This tab's exploration request that has not settled yet, or null. */
  requestKind: ExplorationRequest["kind"] | null;
  /** The decision the panel is open on, or null while it is closed. */
  panelDecisionId: string | null;
  onOpen: (decisionId: string, how: OpenHow) => void;
  onFinish: (decisionId: string) => void;
}

/** Whether a round exists, or undefined while the rounds are still unknown. */
export function roundsExist(
  rounds: { rounds: readonly unknown[] } | undefined,
): boolean | undefined {
  return rounds === undefined ? undefined : rounds.rounds.length > 0;
}

/** Which control starts the next round: none while it is unknown whether a round exists. */
export function startPanelKind(
  hasRounds: boolean | undefined,
): "start" | "next" | null {
  if (hasRounds === undefined) return null;
  return hasRounds ? "next" : "start";
}

export function RoundPanel({
  round,
  isLoading,
  hasRounds,
  decisions,
  lastSubmittedAt,
  activeTurn,
  staleReviewTurn,
  supersessionTurn,
  onRequestNextRound,
  isRequesting,
  onSubmit,
  isSubmitting,
  onOpenDecision,
  exploration,
}: {
  round: RoundResult | undefined;
  isLoading: boolean;
  /** Whether the session has any round, open or submitted. */
  hasRounds: boolean | undefined;
  /** The whole tree, history included — what the "what changed" digest reads. */
  decisions: readonly TreeDecision[];
  /** The most recently submitted round's timestamp, or null when none yet. */
  lastSubmittedAt: string | null;
  /**
   * The turn the session's current turn status belongs to, of any kind —
   * whichever one is actually running or just stopped: a round proposal, a
   * readiness judgment, a stale review, or a supersession check. Feeds the
   * attempt log on the working and failed panels, which show whichever kind
   * is live rather than assuming a round proposal.
   */
  activeTurn: Turn | null;
  /** The session's most recent stale review turn, collapsed beside the what-changed digest. */
  staleReviewTurn: Turn | null;
  /** The session's most recent supersession check turn, collapsed beside the loose ends it proposed. */
  supersessionTurn: Turn | null;
  onRequestNextRound: () => void;
  isRequesting: boolean;
  onSubmit: (roundId: string) => void;
  isSubmitting: boolean;
  /** Opens the decision sheet, which is how a loose end is read in full. */
  onOpenDecision: (decisionId: string) => void;
  exploration: RoundExploration;
}) {
  const t = useT();
  // The card the user is working on. An answered card folds to its question
  // and its answer, so a long round stays readable — but never the one just
  // interacted with, which would pull the answer out from under them.
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (isLoading || !round) {
    return (
      <div className="space-y-3" data-testid="round-panel-loading">
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }

  // What a recent reopen put in doubt, above whatever the round itself is
  // showing: a turn working or failed, the interview's ending, or the cards.
  // Present throughout rather than only alongside cards, since it can name a
  // dependent that will not resurface as a card at all (a reconfirm) or one
  // that resurfaces only once the interviewer's next turn opens a round for
  // it.
  // A batch of reopens holds the session for many turns at a time; this says
  // which of the user's own changes the turn below belongs to. Above the
  // digest, because the digest is what the batch is producing.
  const batch = <BatchProgressPanel sessionId={round.sessionId} />;

  const digest = (
    <ReviewDigestPanel
      sessionId={round.sessionId}
      decisions={decisions}
      lastSubmittedAt={lastSubmittedAt}
      openRoundDecisionIds={
        new Set((round.round?.decisions ?? []).map((card) => card.id))
      }
      onOpenDecision={onOpenDecision}
      turn={staleReviewTurn}
    />
  );

  // The stored status, not the pending promise: a turn outlives the request
  // that started it, so a reload mid-turn must land here too. An exploration's
  // turn is the exception: the owner goes on answering cards while it runs.
  const exploringTurn = isExploringTurn(
    round.runningTurnKind,
    exploration.requestKind !== null,
  );
  if (round.turnStatus === "working" && !exploringTurn) {
    return (
      <div>
        {batch}
        {digest}
        <TurnWorkingPanel startedAt={round.turnStartedAt} turn={activeTurn} />
      </div>
    );
  }

  if (round.turnStatus === "failed") {
    return (
      <div>
        {batch}
        {digest}
        <TurnFailedPanel
          error={round.turnError}
          onRetry={onRequestNextRound}
          isPending={isRequesting}
          turn={activeTurn}
        />
      </div>
    );
  }

  // The session's own state outranks whatever round is lying around: once the
  // interviewer has proposed done, the centre panel is the ending, not cards.
  if (round.state === "done-proposed") {
    return (
      <div>
        {batch}
        {digest}
        <DoneProposedPanel
          sessionId={round.sessionId}
          doneSummary={round.doneSummary}
          decisions={decisions}
          onOpenDecision={onOpenDecision}
          onContinueInterview={onRequestNextRound}
          isContinuing={isRequesting}
          turn={supersessionTurn}
        />
      </div>
    );
  }

  if (round.state === "confirmed") {
    return (
      <div>
        {batch}
        {digest}
        <ConfirmedPanel
          sessionId={round.sessionId}
          doneSummary={round.doneSummary}
        />
      </div>
    );
  }

  if (!round.round) {
    const startKind = startPanelKind(hasRounds);
    return (
      <div data-testid="round-panel-no-round">
        {batch}
        {digest}
        {startKind === "next" && (
          <NextRoundPanel
            onRequest={onRequestNextRound}
            isPending={isRequesting}
          />
        )}
        {startKind === "start" && (
          <StartInterviewPanel
            onStart={onRequestNextRound}
            isPending={isRequesting}
          />
        )}
      </div>
    );
  }

  const cards = round.round.decisions;
  const answered = cards.filter((card) => card.draft !== null).length;
  const complete = cards.length > 0 && answered === cards.length;
  const roundId = round.round.id;
  const summary = summarizeRound(cards);
  const hold = submitHold({
    openDecision: round.openExplorationDecision,
    runningTurnKind: round.runningTurnKind,
    requestKind: exploration.requestKind,
  });
  const holdText = submitHoldText(hold, t);

  return (
    <div>
      {batch}
      {digest}
      <RoundNudge sessionId={round.sessionId} />
      {summary && (
        <p
          className="mb-3 text-sm text-muted-foreground tabular-nums"
          data-testid="round-summary"
        >
          {roundSummaryText(summary, t)}
        </p>
      )}
      {/* The stack clears the submit bar's own height, so the last card can be
          scrolled out from under it rather than read through it. */}
      <div className="space-y-3 pb-20">
        {cards.map((card, index) => (
          <div key={card.id} id={roundCardAnchorId(card.id)}>
            <RoundCard
              card={card}
              index={index}
              disabled={isSubmitting}
              foldable={cards.length > 1}
              expanded={expandedId === card.id}
              onExpandedChange={(open) => setExpandedId(open ? card.id : null)}
              exploration={cardExploration({
                decisionId: card.id,
                explorationState: card.explorationState,
                answered: card.draft !== null,
                openDecision: round.openExplorationDecision,
                turnStatus: round.turnStatus,
                requestPending: exploration.requestKind !== null,
                panelDecisionId: exploration.panelDecisionId,
              })}
              explorationBusy={isExplorationBusy(
                round.turnStatus,
                exploration.requestKind !== null,
              )}
              onOpenExploration={(how) => exploration.onOpen(card.id, how)}
              onFinishExploration={() => exploration.onFinish(card.id)}
            />
          </div>
        ))}
      </div>

      {/* Opaque, not translucent: a translucent bar renders the chips beneath
          it as legible ghosts, which reads as a rendering fault. */}
      <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-t-xl border-t bg-background px-5 py-3">
        <div className="flex items-center gap-3">
          <div
            className="flex gap-1"
            role="img"
            aria-label={t("workspace.progress", {
              answered,
              total: cards.length,
            })}
          >
            {cards.map((card) => (
              <span
                key={card.id}
                className={`h-1.5 w-5 rounded-full ${dotColour(card.draft)}`}
              />
            ))}
          </div>
          <span
            className="text-sm text-muted-foreground tabular-nums"
            data-testid="round-progress"
          >
            {t("workspace.progress", { answered, total: cards.length })}
          </span>
        </div>
        {/* Beside the button where there is room, on a line of its own above
            it where there is not. */}
        {holdText === null ? null : (
          <p
            id="submit-blocked"
            className="order-first basis-full text-sm text-muted-foreground sm:order-none sm:min-w-0 sm:flex-1 sm:basis-0 sm:text-right"
            data-testid="submit-blocked"
          >
            {holdText}
          </p>
        )}
        <Button
          type="button"
          disabled={!complete || isSubmitting || hold !== null}
          aria-describedby={holdText === null ? undefined : "submit-blocked"}
          onClick={() => onSubmit(roundId)}
        >
          {isSubmitting && <Spinner className="size-4" />}
          {t(isSubmitting ? "workspace.submitting" : "workspace.submitRound")}
        </Button>
      </div>
    </div>
  );
}
