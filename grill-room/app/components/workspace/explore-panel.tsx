import { useT } from "@agent-native/core/client/i18n";
import { IconX } from "@tabler/icons-react";
import {
  useEffect,
  useId,
  useRef,
  type ElementType,
  type ReactNode,
} from "react";

import { Markdown } from "@/components/workspace/markdown";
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
import type { TurnStatus } from "@/lib/decisions";
import {
  conversation,
  explorePanelView,
  type Exploration,
  type ExplorationProblem,
  type ExplorationRequest,
  type ExplorePanelView,
} from "@/lib/exploration";
import { roundCardAnchorId } from "@/lib/review-digest";
import { cn } from "@/lib/utils";

export interface ExplorePanelProps {
  /** The question of the card being explored. */
  title: string;
  /** Undefined until it has been read. */
  exploration: Exploration | undefined;
  /** Whether that first reading failed. */
  readFailed: boolean;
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
  onClose: () => void;
}

/**
 * The debate about one card: its question, the conversation so far, and the
 * box the owner writes in. The conversation is a record of who said what, not
 * a chat: no bubbles and no typing dots.
 */
export function ExplorePanel({
  title,
  exploration,
  readFailed,
  turnStatus,
  runningTurnKind,
  request,
  problem,
  draft,
  onDraftChange,
  onSend,
  onTryAgain,
  onFinish,
  onClose,
  as: Title = "h4",
  className,
}: ExplorePanelProps & {
  /** What the title is rendered as; a sheet names itself by its own title. */
  as?: ElementType;
  className?: string;
}) {
  const t = useT();
  const boxId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastMessageRef = useRef<HTMLLIElement>(null);

  const messages = conversation(exploration, request);
  const view = explorePanelView({
    exploration,
    turnStatus,
    runningTurnKind,
    request,
    problem,
  });
  const { tryAgain } = view;

  // A new message is read from its first line, however long it is.
  useEffect(() => {
    if (scrollRef.current && lastMessageRef.current) {
      scrollRef.current.scrollTop = lastMessageRef.current.offsetTop;
    }
  }, [messages.length]);

  return (
    <div
      className={cn("flex min-h-0 flex-col outline-none", className)}
      data-testid="explore-panel"
    >
      <div className="flex items-start gap-3 border-b px-4 py-3">
        <Title className="min-w-0 flex-1 text-sm leading-snug font-medium text-balance text-foreground">
          {title}
        </Title>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-my-1 -mr-2 size-9 shrink-0"
          aria-label={t("workspace.exploreClose")}
          data-testid="explore-close"
          onClick={onClose}
        >
          <IconX className="size-4" />
        </Button>
      </div>

      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-3"
      >
        {exploration === undefined && request === null && !readFailed ? (
          <Skeleton className="h-16 w-full" />
        ) : null}
        {exploration === undefined && readFailed ? (
          <p className="text-sm text-muted-foreground">
            {t("workspace.exploreReadFailed")}
          </p>
        ) : null}
        <ol
          aria-live="polite"
          aria-label={t("workspace.exploreConversation")}
          className="divide-y"
          data-testid="explore-conversation"
        >
          {messages.map((message, index) => (
            <li
              key={message.key}
              ref={index === messages.length - 1 ? lastMessageRef : undefined}
              className="py-3 first:pt-0 last:pb-0"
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
      </div>

      {view.waiting ? (
        <p
          role="status"
          className="relative shrink-0 bg-muted px-4 py-2.5 text-sm text-muted-foreground"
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

      {view.unanswered || view.problem !== null || tryAgain ? (
        <div
          role="alert"
          className="shrink-0 space-y-2 border-t bg-muted px-4 py-3 text-sm"
          data-testid="explore-problem"
        >
          {view.unanswered ? <p>{t("workspace.exploreUnanswered")}</p> : null}
          {view.problem !== null ? (
            <p className="break-words text-muted-foreground">{view.problem}</p>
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

      {view.controls === "none" ? null : (
        <form
          className="shrink-0 space-y-2 border-t px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSend();
          }}
        >
          <Label htmlFor={boxId} className="text-xs">
            {t("workspace.exploreMessageLabel")}
          </Label>
          <Textarea
            id={boxId}
            rows={2}
            className="min-h-0 resize-none"
            value={draft}
            disabled={view.controls === "disabled"}
            onChange={(event) => onDraftChange(event.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PanelButton
              disabled={view.controls === "disabled"}
              onClick={() => onFinish(false)}
            >
              {t("workspace.exploreDone")}
            </PanelButton>
            <PanelButton
              type="submit"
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

/** Outlined like every other control beside the round, whose submit is the one Ember button. */
function PanelButton({
  type = "button",
  disabled,
  onClick,
  children,
}: {
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type={type}
      size="sm"
      variant="outline"
      className="border border-border bg-transparent hover:bg-accent"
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
      '[data-testid="exploration-open"] button, [data-testid="explore"]',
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
        <ExplorePanel {...panel} className="flex-1" />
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
