import {
  actionErrorMessage,
  useActionMutation,
} from "@agent-native/core/client/hooks";
import { useT } from "@agent-native/core/client/i18n";
import { IconLink, IconRefresh } from "@tabler/icons-react";
import { useLayoutEffect, useRef, type FocusEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { AnswerNow } from "@/components/workspace/answer-now";
import { SetAsideDialog } from "@/components/workspace/set-aside-dialog";
import {
  isResolvableByUser,
  LOOSE_END_REASON_LABEL_KEY,
  type LooseEnd,
} from "@/lib/decisions";

/**
 * A settled decision the interviewer believes already answers this loose end.
 * A proposal and nothing more: until it is accepted the decision is as open as
 * every other row here, so it reads as an offer inside the row rather than as
 * an answer replacing it.
 */
function Supersession({
  decisionId,
  supersession,
}: {
  decisionId: string;
  supersession: NonNullable<LooseEnd["supersession"]>;
}) {
  const t = useT();

  const accept = useActionMutation("accept-supersession", {
    onError: (error: unknown) => {
      toast.error(
        actionErrorMessage(error) ?? t("workspace.acceptSupersessionFailed"),
      );
    },
  });

  const dismiss = useActionMutation("dismiss-supersession", {
    onError: (error: unknown) => {
      toast.error(
        actionErrorMessage(error) ?? t("workspace.dismissSupersessionFailed"),
      );
    },
  });

  const busy = accept.isPending || dismiss.isPending;

  return (
    <div
      className="w-full space-y-2 rounded-lg border bg-muted/30 p-3"
      data-testid="supersession"
    >
      <p className="flex items-start gap-1.5 text-xs font-medium">
        <IconLink className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span>
          {t("workspace.supersededBy", {
            title: supersession.byTitle ?? t("workspace.supersededByUnknown"),
          })}
        </span>
      </p>
      <p className="text-sm leading-snug">{supersession.answer}</p>
      {supersession.reason ? (
        <p className="text-xs text-muted-foreground">{supersession.reason}</p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => dismiss.mutate({ decisionId })}
        >
          {t("workspace.dismissSupersession")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => accept.mutate({ decisionId })}
          data-testid="accept-supersession"
        >
          {accept.isPending && <Spinner className="size-4" />}
          {t("workspace.acceptSupersession")}
        </Button>
      </div>
    </div>
  );
}

function Row({
  looseEnd,
  onOpenDecision,
  children,
}: {
  looseEnd: LooseEnd;
  onOpenDecision: (decisionId: string) => void;
  children?: React.ReactNode;
}) {
  const t = useT();

  return (
    <li
      className="rounded-lg border bg-card px-4 py-3"
      data-testid="loose-end"
      data-reason={looseEnd.reason}
    >
      <button
        type="button"
        data-decision-opener={looseEnd.id}
        onClick={() => onOpenDecision(looseEnd.id)}
        className="rounded-sm text-left text-sm leading-snug font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {looseEnd.questionTitle}
      </button>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {t(LOOSE_END_REASON_LABEL_KEY[looseEnd.reason])}
      </p>
      {children ? (
        <div className="mt-2.5 flex flex-wrap items-start gap-2">
          {children}
        </div>
      ) : null}
    </li>
  );
}

/** The decision id a loose-end row's title button opens, or null for any other element. */
function openerId(element: EventTarget | null): string | null {
  return element instanceof HTMLElement
    ? (element.dataset.decisionOpener ?? null)
    : null;
}

/**
 * Keeps focus on a loose end's title button when its row moves to the other
 * group, which remounts it. The list remembers the button that has focus and
 * forgets it once focus moves to another element; a blur to nothing (the row
 * being removed) keeps it. After a render that replaced that button, while
 * nothing has focus, the new button for the same decision takes it.
 */
function useKeepOpenerFocus() {
  const tracked = useRef<{ id: string; element: HTMLElement } | null>(null);

  useLayoutEffect(() => {
    const current = tracked.current;
    if (!current || current.element.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const replacement = document.querySelector<HTMLElement>(
      `[data-decision-opener="${CSS.escape(current.id)}"]`,
    );
    if (!replacement) return;
    tracked.current = { id: current.id, element: replacement };
    replacement.focus();
  });

  return {
    onFocus(event: FocusEvent<HTMLElement>) {
      const id = openerId(event.target);
      if (id !== null) tracked.current = { id, element: event.target };
    },
    onBlur(event: FocusEvent<HTMLElement>) {
      if (openerId(event.target) === null) return;
      if (event.relatedTarget instanceof Element) tracked.current = null;
    },
  };
}

/**
 * Everything still blocking confirmation. The four steering moves are the
 * user's to close, by answering or setting aside; stale, unplaced and never
 * answered are the interviewer's, so they are grouped under the one thing that
 * resolves them — another round.
 */
export function LooseEndList({
  looseEnds,
  isLoading,
  onOpenDecision,
  onContinueInterview,
  isContinuing,
}: {
  looseEnds: readonly LooseEnd[];
  isLoading: boolean;
  onOpenDecision: (decisionId: string) => void;
  onContinueInterview: () => void;
  isContinuing: boolean;
}) {
  const t = useT();
  const keepOpenerFocus = useKeepOpenerFocus();

  if (isLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
    );
  }

  if (looseEnds.length === 0) {
    return (
      <p
        className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground"
        data-testid="loose-ends-clear"
      >
        {t("workspace.looseEndsClear")}
      </p>
    );
  }

  const mine = looseEnds.filter((end) => isResolvableByUser(end.reason));
  const theirs = looseEnds.filter((end) => !isResolvableByUser(end.reason));
  // A deferred decision comes back as a card at the next round, so it is also
  // resolved by continuing the interview. Only needed while there is no
  // interviewer's loose end, whose own button already continues it.
  const offerContinueForDeferred =
    theirs.length === 0 && mine.some((end) => end.reason === "deferred");

  return (
    <div className="space-y-4" {...keepOpenerFocus}>
      {mine.length > 0 ? (
        <div className="space-y-2">
          <ul className="space-y-2">
            {mine.map((looseEnd) => (
              <Row
                key={looseEnd.id}
                looseEnd={looseEnd}
                onOpenDecision={onOpenDecision}
              >
                {looseEnd.supersession ? (
                  <Supersession
                    decisionId={looseEnd.id}
                    supersession={looseEnd.supersession}
                  />
                ) : null}
                <AnswerNow decisionId={looseEnd.id} />
                <SetAsideDialog
                  decisionId={looseEnd.id}
                  questionTitle={looseEnd.questionTitle}
                />
              </Row>
            ))}
          </ul>
          {offerContinueForDeferred ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                {t("workspace.looseEndsDeferredNote")}
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isContinuing}
                onClick={onContinueInterview}
                data-testid="continue-deferred"
              >
                {isContinuing ? (
                  <Spinner className="size-4" />
                ) : (
                  <IconRefresh className="size-4" />
                )}
                {t("workspace.continueInterview")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {theirs.length > 0 ? (
        <div className="space-y-2">
          <ul className="space-y-2">
            {theirs.map((looseEnd) => (
              <Row
                key={looseEnd.id}
                looseEnd={looseEnd}
                onOpenDecision={onOpenDecision}
              />
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              {t("workspace.looseEndsInterviewerNote")}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isContinuing}
              onClick={onContinueInterview}
            >
              {isContinuing ? (
                <Spinner className="size-4" />
              ) : (
                <IconRefresh className="size-4" />
              )}
              {t("workspace.continueInterview")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
