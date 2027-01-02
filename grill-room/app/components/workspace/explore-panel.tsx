import { useT } from "@agent-native/core/client/i18n";
import { IconX } from "@tabler/icons-react";
import {
  useEffect,
  useId,
  useRef,
  type ElementType,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Markdown } from "@/components/workspace/markdown";
import type { RoundCard, TurnStatus } from "@/lib/decisions";
import {
  conversation,
  explorePanelView,
  standing,
  type Exploration,
  type ExplorationProblem,
  type ExplorationRequest,
  type ExplorePanelView,
  type OpenDecision,
} from "@/lib/exploration";
import { roundCardAnchorId } from "@/lib/review-digest";
import { cn } from "@/lib/utils";

export interface ExplorePanelProps {
  /** The question of the card being explored. */
  title: string;
  /** Undefined until it has been read. */
  exploration: Exploration | undefined;
  /** Whether it was read before the panel was opened to read it. */
  outdated: boolean;
  /** Whether that first reading failed. */
  readFailed: boolean;
  /** The explored card in the open round, or null when it is not in it. */
  card: RoundCard | null;
  openDecision: OpenDecision;
  turnStatus: TurnStatus;
  runningTurnKind: string | null;
  /** This tab's request about this exploration that has not settled yet. */
  request: ExplorationRequest | null;
  /** How this tab's last request ended, when it did not succeed. */
  problem: ExplorationProblem | null;
  /** The text in the message box. */
  draft: string;
  onDraftChange: (text: string) => void;
  onSend: () => void;
  onTryAgain: (request: NonNullable<ExplorePanelView["tryAgain"]>) => void;
  onFinish: (withoutSummary: boolean) => void;
  /** Opens the add-decision dialog with a decision the interviewer offered. */
  onAddDecision: (offered: RoundCard["offeredDecisions"][number]) => void;
  onClose: () => void;
  /** The panel's root, which takes focus back from that dialog. */
  rootRef?: Ref<HTMLDivElement>;
}

/**
 * The debate about one card: its question, the conversation so far, and the
 * box the owner writes in. The conversation is a record of who said what, not
 * a chat: no bubbles and no typing dots.
 */
export function ExplorePanel({
  title,
  exploration,
  outdated,
  readFailed,
  card,
  openDecision,
  turnStatus,
  runningTurnKind,
  request,
  problem,
  draft,
  onDraftChange,
  onSend,
  onTryAgain,
  onFinish,
  onAddDecision,
  onClose,
  rootRef,
  as: Title = "h4",
  compact = false,
  className,
}: ExplorePanelProps & {
  /** What the title is rendered as; a sheet names itself by its own title. */
  as?: ElementType;
  /** Shares the column with the tree, so the conversation gets what height there is. */
  compact?: boolean;
  className?: string;
}) {
  const t = useT();
  const boxId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastMessageRef = useRef<HTMLLIElement>(null);

  const messages = conversation(exploration, request);
  const view = explorePanelView({
    exploration,
    outdated,
    card,
    openDecision,
    turnStatus,
    runningTurnKind,
    request,
    problem,
  });
  const showsOffers =
    view.waiting === null &&
    messages[messages.length - 1]?.author === "interviewer";
  const { tryAgain } = view;
  const saysSomething =
    view.unanswered || view.problem !== null || tryAgain !== null;

  // What is being waited for, or what went wrong, stays in view at the end of
  // the conversation. Otherwise a new message is read from its first line.
  const status =
    view.waiting !== null || saysSomething
      ? `${view.waiting} ${view.unanswered} ${view.problem}`
      : null;
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    scroller.scrollTop =
      status === null
        ? (lastMessageRef.current?.offsetTop ?? 0)
        : scroller.scrollHeight;
  }, [messages.length, status, compact]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className={cn("flex min-h-0 flex-col outline-none", className)}
      data-testid="explore-panel"
    >
      <div className="flex shrink-0 items-start gap-3 border-b px-4 py-1">
        <Title className="min-w-0 py-2 flex-1 text-sm leading-snug font-medium text-balance text-foreground">
          {title}
        </Title>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-mr-2 size-9 shrink-0"
          aria-label={t("workspace.exploreClose")}
          data-testid="explore-close"
          onClick={onClose}
        >
          <IconX className="size-4" />
        </Button>
      </div>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        {exploration === undefined && request === null && !readFailed ? (
          <div className="px-4 py-3">
            <Skeleton className="h-16 w-full" />
          </div>
        ) : null}
        {exploration === undefined && readFailed ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {t("workspace.exploreReadFailed")}
          </p>
        ) : null}
        <ol
          aria-live="polite"
          aria-label={t("workspace.exploreConversation")}
          className="divide-y px-4"
          data-testid="explore-conversation"
        >
          {messages.map((message, index) => (
            <li
              key={message.key}
              ref={index === messages.length - 1 ? lastMessageRef : undefined}
              className="py-3"
              data-testid="explore-message"
              data-author={message.author}
            >
              <p className="font-mono text-xs tracking-[0.04em] text-muted-foreground uppercase">
                {t(
                  message.author === "owner"
                    ? "workspace.exploreYou"
                    : "workspace.exploreInterviewer",
                )}
              </p>
              <Markdown
                text={message.text}
                className="mt-1 text-sm leading-relaxed break-words"
              />
            </li>
          ))}
        </ol>
        {showsOffers && card !== null ? (
          <PanelOffers card={card} onAddDecision={onAddDecision} />
        ) : null}
        {view.waiting ? (
          <p
            role="status"
            className="relative bg-muted px-4 py-2.5 text-sm text-muted-foreground"
            data-testid="explore-waiting"
          >
            <span
              aria-hidden
              className="absolute inset-x-0 top-0 h-0.5 bg-primary"
            />
            {t(
              view.waiting === "summary"
                ? "workspace.exploreWritingSummary"
                : "workspace.exploreWriting",
            )}
          </p>
        ) : null}

        {saysSomething ? (
          <div
            role="alert"
            className="space-y-2 border-t bg-muted px-4 py-3 text-sm"
            data-testid="explore-problem"
          >
            {view.unanswered ? <p>{t("workspace.exploreUnanswered")}</p> : null}
            {view.problem !== null ? (
              <p className="break-words text-muted-foreground">
                {view.problem}
              </p>
            ) : null}
            {tryAgain ? (
              <div className="flex flex-wrap gap-2">
                <PanelButton onClick={() => onTryAgain(tryAgain)}>
                  {t("workspace.retry")}
                </PanelButton>
                {view.endWithoutSummary ? (
                  <PanelButton onClick={() => onFinish(true)}>
                    {t("workspace.exploreEndWithoutSummary")}
                  </PanelButton>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {view.controls === "none" ? null : (
        <form
          className={cn(
            "shrink-0 space-y-2 border-t px-4",
            compact ? "py-2" : "py-3",
          )}
          onSubmit={(event) => {
            event.preventDefault();
            onSend();
          }}
        >
          <Label htmlFor={boxId} className={compact ? "sr-only" : "text-xs"}>
            {t("workspace.exploreMessageLabel")}
          </Label>
          <Textarea
            id={boxId}
            rows={compact ? 1 : 2}
            className="min-h-0 resize-none"
            value={draft}
            disabled={view.controls === "disabled"}
            onChange={(event) => onDraftChange(event.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {view.controls === "send-only" ? null : (
              <PanelButton
                disabled={view.controls === "disabled"}
                onClick={() => onFinish(false)}
              >
                {t("workspace.exploreDone")}
              </PanelButton>
            )}
            <PanelButton
              type="submit"
              className="ml-auto"
              disabled={view.controls === "disabled" || draft.trim() === ""}
            >
              {t("workspace.exploreSend")}
            </PanelButton>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * What the interviewer offers, after its last message. An answer is confirmed
 * on the card, so only a decision of its own has a button here.
 */
function PanelOffers({
  card,
  onAddDecision,
}: {
  card: RoundCard;
  onAddDecision: ExplorePanelProps["onAddDecision"];
}) {
  const t = useT();
  const { preparedAnswer, pushBackSuggestion } = standing(card);

  return (
    <>
      {preparedAnswer ? (
        <PanelOffer
          testId="panel-prepared-answer"
          heading={t("workspace.preparedAnswer")}
          text={preparedAnswer.text}
        >
          <p className="text-xs text-muted-foreground">
            {t("workspace.confirmOnCard")}
          </p>
        </PanelOffer>
      ) : null}
      {pushBackSuggestion ? (
        <PanelOffer
          testId="panel-push-back-suggestion"
          heading={t("workspace.pushBackSuggestion")}
          text={pushBackSuggestion.reason}
        >
          <p className="text-xs text-muted-foreground">
            {t("workspace.confirmOnCard")}
          </p>
        </PanelOffer>
      ) : null}
      {card.offeredDecisions.map((offered) => (
        <PanelOffer
          key={offered.title}
          testId="offered-decision"
          heading={t("workspace.offeredDecision")}
          text={offered.title}
        >
          {offered.body.trim() === "" ? null : (
            <p className="text-sm break-words whitespace-pre-wrap text-muted-foreground">
              {offered.body}
            </p>
          )}
          <PanelButton onClick={() => onAddDecision(offered)}>
            {t("workspace.offeredDecisionAdd")}
          </PanelButton>
        </PanelOffer>
      ))}
    </>
  );
}

function PanelOffer({
  testId,
  heading,
  text,
  children,
}: {
  testId: string;
  heading: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2 border-t px-4 py-3" data-testid={testId}>
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {heading}
      </p>
      <p className="text-sm break-words whitespace-pre-wrap">{text}</p>
      {children}
    </div>
  );
}

/** Outlined like every other control beside the round, whose submit is the one Ember button. */
function PanelButton({
  type = "button",
  disabled,
  onClick,
  className,
  children,
}: {
  type?: "button" | "submit";
  className?: string;
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type={type}
      size="sm"
      variant="outline"
      className={cn(
        "border border-border bg-transparent hover:bg-accent",
        className,
      )}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Hands focus back to the card the panel was about, unless something else already has it. */
function focusExploredCard(decisionId: string) {
  if (document.activeElement && document.activeElement !== document.body) {
    return;
  }
  document
    .getElementById(roundCardAnchorId(decisionId))
    ?.querySelector<HTMLElement>(
      '[data-testid="exploration-open"] button, [data-testid="explore"]:enabled, [data-testid="read-conversation"]',
    )
    ?.focus({ preventScroll: true });
}

/**
 * The panel in the design tree's place. The tree waits in a tab at the bottom
 * of the column, which opens it over the lower half.
 */
export function ExploreColumn({
  decisionId,
  panel,
  tree,
  settled,
  total,
  treeOpen,
  onToggleTree,
}: {
  decisionId: string;
  panel: ExplorePanelProps;
  /** The column's own design tree and footer, unchanged. */
  tree: ReactNode;
  settled: number;
  total: number;
  treeOpen: boolean;
  onToggleTree: () => void;
}) {
  const t = useT();
  const treeId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
    return () => focusExploredCard(decisionId);
  }, [decisionId]);

  return (
    <>
      <h3 className="pb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t("workspace.exploreHeading")}
      </h3>
      <div
        ref={panelRef}
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col rounded-xl border bg-card/50 outline-none"
      >
        <ExplorePanel {...panel} compact={treeOpen} className="flex-1" />
      </div>
      {treeOpen ? (
        <div
          id={treeId}
          className="mt-2 flex min-h-0 flex-1 flex-col rounded-xl border bg-card/50"
          data-testid="tree-tab-content"
        >
          {tree}
        </div>
      ) : null}
      <button
        type="button"
        aria-expanded={treeOpen}
        aria-controls={treeOpen ? treeId : undefined}
        className="mt-2 flex min-h-9 shrink-0 items-center justify-between gap-3 rounded-md border bg-card px-3 py-2 text-xs tabular-nums hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        data-testid="tree-tab"
        onClick={onToggleTree}
      >
        <span className="font-medium">{t("workspace.treeHeading")}</span>
        <span className="text-muted-foreground">
          {t("workspace.treeSettled", { settled, total })}
        </span>
      </button>
    </>
  );
}

/** The panel as a sheet from the right, for widths where the tree has no column. */
export function ExploreSheet({
  decisionId,
  open,
  panel,
}: {
  decisionId: string;
  open: boolean;
  panel: ExplorePanelProps;
}) {
  const t = useT();

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) panel.onClose();
      }}
    >
      <SheetContent
        side="right"
        showClose={false}
        className="flex w-full flex-col p-0 sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusExploredCard(decisionId);
        }}
      >
        <SheetDescription className="sr-only">
          {t("workspace.exploreSheetDescription")}
        </SheetDescription>
        <ExplorePanel {...panel} as={SheetTitle} className="flex-1" />
      </SheetContent>
    </Sheet>
  );
}
