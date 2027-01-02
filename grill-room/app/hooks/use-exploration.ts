import {
  actionErrorMessage,
  callAction,
  useActionMutation,
  useActionQuery,
} from "@agent-native/core/client/hooks";
import { useT } from "@agent-native/core/client/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { actionErrorCode } from "@/lib/decisions";
import {
  explorationReadDue,
  isExploringTurn,
  isRefusal,
  messageSaved,
  type Exploration,
  type ExplorationProblem,
  type ExplorationRequest,
  type OpenHow,
} from "@/lib/exploration";

/** Tailwind's `lg`, from which the design tree has a column of its own. */
const LG = "(min-width: 64rem)";

function onLgChange(changed: () => void) {
  const query = window.matchMedia(LG);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

/** Whether the window is `lg` or wider, as it is now. */
function useIsLg(): boolean {
  return useSyncExternalStore(
    onLgChange,
    () => window.matchMedia(LG).matches,
    () => true,
  );
}

interface ExplorationState {
  /** The decision the panel is about. Kept once the panel closes, for its request and its draft. */
  subject: string | null;
  panelOpen: boolean;
  /**
   * When the panel was opened to read a finished exploration, or null when it
   * is on an open one. A message sent from it makes it one of those.
   */
  readingSince: number | null;
  treeOpen: boolean;
  /** The text in the message box. */
  draft: string;
  request: ExplorationRequest | null;
  problem: ExplorationProblem | null;
}

const NOTHING_EXPLORED: ExplorationState = {
  subject: null,
  panelOpen: false,
  readingSince: null,
  treeOpen: false,
  draft: "",
  request: null,
  problem: null,
};

/**
 * The workspace's exploration: the panel, the conversation it shows, and the
 * four requests that move it. The route calls it before it reads the round,
 * because `requestPending` is what makes that reading poll.
 */
export function useExploration({
  sessionId,
  timeoutMs,
  turnPollMs,
  startingPollMs,
}: {
  sessionId: string;
  timeoutMs: number;
  /** How often to read while the round says a turn is working. */
  turnPollMs: number;
  /** How often to read until it does. */
  startingPollMs: number;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const isLg = useIsLg();
  const [state, setState] = useState(NOTHING_EXPLORED);
  const [shownSession, setShownSession] = useState(sessionId);
  const { subject, panelOpen, readingSince, request, problem } = state;

  // The route's own reading of the round, observed rather than polled again.
  const { data: round } = useActionQuery(
    "get-current-round",
    { sessionId },
    { enabled: sessionId.length > 0 },
  );
  const turnStatus = round?.turnStatus ?? "idle";
  const kind = round?.runningTurnKind ?? null;

  // The round and the exploration are separate readings that stop polling
  // together, so once an exploring turn ends the conversation is read once
  // more, and until then the panel goes on waiting for it.
  const [lastKind, setLastKind] = useState(kind);
  const [catchingUp, setCatchingUp] = useState<{
    decisionId: string;
    turnKind: string | null;
  } | null>(null);
  if (kind !== lastKind) {
    setLastKind(kind);
    if (subject !== null && explorationReadDue(lastKind, kind)) {
      setCatchingUp({ decisionId: subject, turnKind: lastKind });
    }
  }

  // The route stays mounted from one session to the next.
  if (sessionId !== shownSession) {
    setShownSession(sessionId);
    setState(NOTHING_EXPLORED);
    setCatchingUp(null);
  }

  /** What a request finds when it settles, whatever was rendered when it was made. */
  const current = useRef({ sessionId, panelOpen });
  useEffect(() => {
    current.current = { sessionId, panelOpen };
    return () => {
      current.current = { sessionId: "", panelOpen: false };
    };
  }, [sessionId, panelOpen]);

  const requestPending = request !== null;
  const exploringTurn = isExploringTurn(kind, requestPending);

  const { data, dataUpdatedAt, isError } = useActionQuery(
    "get-exploration",
    { decisionId: subject ?? "" },
    {
      enabled: subject !== null && panelOpen,
      // Another tab, or a turn that ended with the panel closed, may have
      // moved it since it was last read.
      staleTime: 0,
      refetchInterval: !exploringTurn
        ? false
        : turnStatus === "working"
          ? turnPollMs
          : startingPollMs,
    },
  );
  const exploration = data?.exploration;

  /** Read the exploration now. Undefined when it cannot be read. */
  async function readExploration(
    decisionId: string,
  ): Promise<Exploration | undefined> {
    try {
      const read = await callAction(
        "get-exploration",
        { decisionId },
        { method: "GET" },
      );
      queryClient.setQueryData(
        ["action", "get-exploration", { decisionId }],
        read,
      );
      return read.exploration;
    } catch {
      return undefined;
    }
  }

  useEffect(() => {
    if (catchingUp === null) return;
    void readExploration(catchingUp.decisionId).finally(() =>
      setCatchingUp((reading) => (reading === catchingUp ? null : reading)),
    );
    // oxlint-disable-next-line react/exhaustive-deps -- `readExploration` is a new function on every render, so listing it would read again on every render
  }, [catchingUp]);

  // Finished in another tab, or by a turn this tab lost its request to. A
  // request that ended by saying something keeps the panel there to say it.
  const saysSomething =
    problem !== null &&
    (problem.during === "start" || problem.refused || problem.unsent);
  const endedElsewhere =
    panelOpen &&
    readingSince === null &&
    exploration !== undefined &&
    exploration?.state !== "open" &&
    round !== undefined &&
    round.openExplorationDecision?.id !== subject &&
    !exploringTurn &&
    catchingUp === null &&
    !saysSomething;
  if (endedElsewhere) setState({ ...state, panelOpen: false });

  const options = { timeoutMs };
  const start = useActionMutation("start-exploration", options);
  const send = useActionMutation("send-exploration-message", options);
  const retry = useActionMutation("retry-exploration-reply", options);
  const finish = useActionMutation("finish-exploration", options);

  /** Opens a finished exploration again, as part of sending a message in it. */
  async function reopen(decisionId: string) {
    const opened = await start.mutateAsync({ decisionId });
    queryClient.setQueryData(
      ["action", "get-exploration", { decisionId }],
      opened,
    );
  }

  function ask(asked: ExplorationRequest): Promise<unknown> {
    const { decisionId } = asked;
    switch (asked.kind) {
      case "start":
        return start.mutateAsync({ decisionId });
      case "send":
        return send.mutateAsync({ decisionId, text: asked.text });
      case "retry":
        return retry.mutateAsync({ decisionId });
      case "finish":
        return finish.mutateAsync({
          decisionId,
          withoutSummary: asked.withoutSummary,
        });
    }
  }

  /**
   * Makes a request and, once it settles, reads the exploration and the round
   * again before anything on screen changes, so no reading from during the
   * turn is shown as if it came after it. `reopens` makes it a message in a
   * finished exploration, which is sent only once that one is open again.
   */
  async function run(
    asked: ExplorationRequest,
    changes: Partial<ExplorationState> = {},
    { fromMarker = false, reopens = false } = {},
  ) {
    const { decisionId } = asked;
    setState((before) => ({
      ...before,
      ...changes,
      subject: decisionId,
      request: asked,
      problem: null,
    }));

    let error: unknown = null;
    let reopened = false;
    try {
      if (reopens) {
        await reopen(decisionId);
        reopened = true;
      }
      await ask(asked);
    } catch (caught) {
      error = caught ?? new Error("The request failed.");
    }

    void queryClient.invalidateQueries({ queryKey: ["action"] });
    const [read] = await Promise.all([
      readExploration(decisionId),
      queryClient.refetchQueries(
        { queryKey: ["action", "get-current-round", { sessionId }] },
        { cancelRefetch: false },
      ),
    ]);

    const nowOnOpen =
      asked.kind === "send" && (reopened || read?.state === "open")
        ? { readingSince: null }
        : {};
    const finished =
      asked.kind === "finish" && (error === null || read?.state === "done");
    if (error === null || finished) {
      setState((before) =>
        before.request === asked
          ? {
              ...before,
              ...nowOnOpen,
              request: null,
              ...(finished ? { panelOpen: false, draft: "" } : {}),
            }
          : before,
      );
      return;
    }

    const code = actionErrorCode(error);
    const unsent = asked.kind === "send" && !messageSaved(read, asked);
    const problemNow: ExplorationProblem = {
      decisionId,
      during: asked.kind,
      refused: isRefusal(code),
      coded: code !== undefined,
      unsent,
      message: actionErrorMessage(error) ?? t("workspace.exploreFailed"),
    };
    const here = current.current.sessionId === sessionId;
    const opensPanel = here && fromMarker;
    if (!opensPanel && !(here && current.current.panelOpen)) {
      toast.error(problemNow.message);
    }
    setState((before) =>
      before.request === asked
        ? {
            ...before,
            ...nowOnOpen,
            request: null,
            problem: problemNow,
            ...(unsent ? { draft: asked.text } : {}),
            ...(opensPanel && !before.panelOpen
              ? { panelOpen: true, treeOpen: false }
              : {}),
          }
        : before,
    );
  }

  /** What the panel starts from each time it opens on a card. */
  function opening(decisionId: string): Partial<ExplorationState> {
    return {
      panelOpen: true,
      readingSince: null,
      treeOpen: false,
      ...(decisionId === subject ? {} : { draft: "" }),
    };
  }

  function startExploring(decisionId: string) {
    if (requestPending) return;
    void run({ kind: "start", decisionId }, opening(decisionId));
  }

  return {
    /** Whether a request of this tab has not settled yet. */
    requestPending,
    requestKind: request?.kind ?? null,
    /** The decision the panel is about, also just after it closed. */
    subject,
    panelOpen,
    /** The decision the panel is open on, or null while it is closed. */
    panelDecisionId: panelOpen ? subject : null,
    isLg,
    treeOpen: state.treeOpen,
    toggleTree: () =>
      setState((before) => ({ ...before, treeOpen: !before.treeOpen })),
    open: (decisionId: string, how: OpenHow) => {
      if (how === "start") {
        startExploring(decisionId);
        return;
      }
      setState((before) => ({
        ...before,
        ...opening(decisionId),
        readingSince: how === "read" ? Date.now() : null,
        subject: decisionId,
        problem:
          before.problem?.decisionId === decisionId ? before.problem : null,
      }));
    },
    /** `Done exploring` on the card's marker. */
    finishFromMarker: (decisionId: string) => {
      if (requestPending) return;
      void run(
        { kind: "finish", decisionId, withoutSummary: false },
        {
          readingSince: null,
          ...(decisionId === subject ? {} : { draft: "" }),
        },
        { fromMarker: true },
      );
    },
    /** Everything the panel shows and does, but its title. */
    panel: {
      exploration,
      outdated: readingSince !== null && dataUpdatedAt <= readingSince,
      readFailed: isError,
      card:
        round?.round?.decisions.find((decision) => decision.id === subject) ??
        null,
      openDecision: round?.openExplorationDecision ?? null,
      turnStatus,
      runningTurnKind: kind ?? catchingUp?.turnKind ?? null,
      request,
      problem,
      draft: state.draft,
      onDraftChange: (draft: string) =>
        setState((before) => ({ ...before, draft })),
      onSend: () => {
        if (requestPending || subject === null || state.draft.trim() === "") {
          return;
        }
        void run(
          {
            kind: "send",
            decisionId: subject,
            text: state.draft,
            after: exploration?.messages.length ?? 0,
          },
          { draft: "" },
          { reopens: exploration?.state === "done" },
        );
      },
      onTryAgain: (again: "start" | "retry" | "finish") => {
        if (requestPending || subject === null) return;
        if (again === "start") startExploring(subject);
        else if (again === "retry") {
          void run({ kind: "retry", decisionId: subject });
        } else {
          void run({
            kind: "finish",
            decisionId: subject,
            withoutSummary: false,
          });
        }
      },
      onFinish: (withoutSummary: boolean) => {
        if (requestPending || subject === null) return;
        void run({ kind: "finish", decisionId: subject, withoutSummary });
      },
      onClose: () => setState((before) => ({ ...before, panelOpen: false })),
    },
  };
}
