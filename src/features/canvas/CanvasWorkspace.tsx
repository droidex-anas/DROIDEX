import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import './canvasAnimations.css';
import './canvasBloom.css';
import './canvasBoard.css';
import './canvasBoardSelection.css';
import './canvasBoardTools.css';
import './canvasPresence.css';
import { AgentPaneExpand } from '../../components/agents/AgentPaneExpand';
import { useStoreSelector } from '../../hooks/useStore';
import { getRuntimeHealth, subscribeRuntimeHealth } from '../../lib/runtimeHealth';
import { boardHistory, canvasClient as canvas, frameRemovals, variantSets } from './canvasClient';
import { canvasMessage } from './client';
import { CanvasMenu } from './CanvasMenu';
import type { CanvasBoardHandle } from './CanvasBoard';
import { CanvasBoardMount, DocumentMount, type ShownDocument } from './CanvasBoardMount';
import {
  CanvasAction,
  CanvasEmptyState,
  CanvasNote,
  CanvasPlate,
  CanvasStatus,
  CanvasToolsMissing,
} from './CanvasPaneStates';
import {
  acknowledgeAttachment,
  attachCanvasToChat,
  chooseCanvasForChat,
  owedAttachment,
} from './canvasChats';
import {
  initialCanvasPaneState,
  lacksCanvasTools,
  outdatedCanvasMessage,
  SELECT_MODE,
  type BoardInteraction,
  openSourceFrame,
  openSourcePanel,
  reduceCanvasPane,
  watchedCanvasId,
  type CanvasPaneState,
} from './canvasState';
import type { Viewport } from './canvasGeometry';
import { CanvasSourceSlot } from './CanvasSourceSlot';
import { useCloseCanvasTab } from './leaveDeletedCanvas';

export function CanvasWorkspace({
  appSessionId,
  canvasId,
  namedCanvasId,
  frameId,
  designSystemId,
  designSystemVersion,
  isExpanded,
  onToggleExpanded,
  onAttachmentChange,
}: {
  appSessionId: string;
  /** The attachment the app already knows of, so a reopened pane does not blink. */
  canvasId: string | null;
  /** An explicit Open target, viewed without moving the chat's attachment. */
  namedCanvasId?: string;
  /** The frame the opener meant, focused once the board has it. */
  frameId?: string;
  /** The design system document shown in place of the board. */
  designSystemId?: string;
  /** The document's version; absent shows the latest. */
  designSystemVersion?: number;
  isExpanded: boolean;
  onToggleExpanded: () => void;
  onAttachmentChange: (appSessionId: string, canvasId: string | null) => void;
}) {
  const [state, dispatch] = useReducer(reduceCanvasPane, namedCanvasId ?? canvasId, (initialId) =>
    initialCanvasPaneState(
      initialId,
      namedCanvasId === undefined ? (owedAttachment(appSessionId)?.message ?? null) : null,
    ),
  );
  const [reopenCount, setReopenCount] = useState(0);
  const currentTarget = useRef({ appSessionId, namedCanvasId });
  currentTarget.current = { appSessionId, namedCanvasId };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const attach = useCallback(
    (attached: string | null, outdatedName?: string) => {
      dispatch({ type: 'attached', canvasId: attached, outdatedName });
      onAttachmentChange(appSessionId, attached);
    },
    [appSessionId, onAttachmentChange],
  );

  // A Canvas request made while the bridge's socket is closed is refused, not
  // queued, so the attachment is read once the socket opens and again each time
  // it reopens: a cold start, a reload or a sidecar restart needs no Try again.
  const connected = useSyncExternalStore(subscribeRuntimeHealth, transportOpen);

  // The sidecar owns the attachment; a named Open views its target directly.
  useEffect(() => {
    if (namedCanvasId !== undefined) {
      dispatch({ type: 'selected', canvasId: namedCanvasId });
      if (!connected) return;
      // The app still learns the attachment without the view moving to it: it
      // decides whether this canvas's frames can be pinned to the chat. A read
      // that fails leaves them unpinnable, which is all it costs.
      let active = true;
      canvas.attachment(appSessionId).then(
        ({ canvasId: attached, outdated }) => {
          if (!active) return;
          onAttachmentChange(appSessionId, attached);
          // A restored tab can name the chat's own old canvas, whose board never comes.
          if (outdated?.canvasId === namedCanvasId)
            dispatch({ type: 'failed', message: outdatedCanvasMessage(outdated.name) });
        },
        () => undefined,
      );
      return () => {
        active = false;
      };
    }
    // An attachment this chat still owes decides what the pane shows: reading
    // the sidecar now would report the state that operation has not reached.
    const owed = owedAttachment(appSessionId);
    if (owed) {
      dispatch({ type: 'attach-failed', message: owed.message });
      return;
    }
    if (!connected) return;
    let active = true;
    canvas
      .attachment(appSessionId)
      .then(({ canvasId: attached, outdated }) => {
        if (active) attach(attached, outdated?.name);
      })
      .catch((error: unknown) => {
        if (active) dispatch({ type: 'failed', message: canvasMessage(error) });
      });
    return () => {
      active = false;
    };
  }, [appSessionId, attach, connected, namedCanvasId, onAttachmentChange, reopenCount]);

  const watched = watchedCanvasId(state);
  useEffect(() => {
    if (watched === null) return undefined;
    return canvas.subscribeCanvas(watched, (snapshot) => {
      dispatch({ type: 'snapshot', snapshot });
    });
  }, [watched]);

  // A deleted canvas's last change only empties its board; the summaries
  // broadcast after it no longer lists the canvas. The chat is then left
  // without one, and a tab that only viewed it closes.
  const closeCanvasTab = useCloseCanvasTab();
  useEffect(() => {
    if (watched === null) return undefined;
    return canvas.subscribeSummaries((summaries) => {
      if (summaries.some((summary) => summary.canvasId === watched)) return;
      frameRemovals.forget(watched);
      variantSets.forget(watched);
      boardHistory.forget(watched);
      if (namedCanvasId === undefined) attach(null);
      else closeCanvasTab(appSessionId);
    });
  }, [appSessionId, attach, closeCanvasTab, namedCanvasId, watched]);

  // Mode and selection belong to the canvas on screen, so showing another one
  // starts from Select with nothing picked.
  const [interactionCanvasId, setInteractionCanvasId] = useState(watched);
  const [interaction, setInteraction] = useState(SELECT_MODE);
  if (interactionCanvasId !== watched) {
    setInteractionCanvasId(watched);
    setInteraction(SELECT_MODE);
  }

  // The opener's frame is focused once the board is up, and only once per
  // target: re-running it on every snapshot would drag the viewport back while
  // the user was reading somewhere else.
  const boardRef = useRef<CanvasBoardHandle | null>(null);
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (frameId === undefined || watched === null) return;
    const target = `${watched}:${frameId}`;
    if (focused.current === target || !boardRef.current) return;
    focused.current = target;
    boardRef.current.focusFrame(frameId);
  }, [frameId, watched, state]);
  // A document hides the board, so the frame that next brings it back is focused again.
  useEffect(() => {
    if (designSystemId !== undefined) focused.current = null;
  }, [designSystemId]);
  const leaveBoard = useCallback((viewport: Viewport) => {
    dispatch({ type: 'board-left', viewport });
  }, []);
  const handleOpenSource = useCallback((designId: string) => {
    dispatch(openSourcePanel(designId));
  }, []);
  const handleShowLayers = useCallback((shown: boolean) => {
    dispatch({ type: 'show-layers', shown });
  }, []);
  const shownDocument = useMemo(
    () =>
      designSystemId === undefined
        ? null
        : {
            id: designSystemId,
            ...(designSystemVersion === undefined ? {} : { version: designSystemVersion }),
          },
    [designSystemId, designSystemVersion],
  );

  /**
   * Starts the canvas this chat is owed, or replays the one it already owes:
   * `canvasChats` keeps the create mutation ID and the attach target, so Try
   * again cannot leave a second canvas behind.
   */
  const attachOwed = () => {
    dispatch({ type: 'attaching' });
    void settle(attachCanvasToChat(canvas, appSessionId, { canvasId: null }));
  };

  /** The canvas the user chose in place of whatever this chat owed. */
  const chooseCanvas = (chosen: string) =>
    settle(chooseCanvasForChat(canvas, appSessionId, chosen));

  const settle = (attaching: Promise<string | null>): Promise<void> =>
    attaching.then(
      (attached) => {
        acknowledgeAttachment(appSessionId);
        if (!mounted.current || currentTarget.current.appSessionId !== appSessionId) return;
        onAttachmentChange(appSessionId, attached);
        if (currentTarget.current.namedCanvasId === undefined)
          dispatch({ type: 'settled', canvasId: attached });
      },
      (error: unknown) => {
        if (
          mounted.current &&
          currentTarget.current.appSessionId === appSessionId &&
          currentTarget.current.namedCanvasId === undefined
        )
          dispatch({ type: 'attach-failed', message: canvasMessage(error) });
      },
    );

  return (
    // The source panel takes a column at the right, so the board beside it
    // narrows instead of losing half its height.
    <div data-testid="canvas-workspace" className="flex h-full min-h-0 bg-bg">
      <div className="canvas-pane-column relative flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Expanded, the window's top row carries the canvas name and the
            Chat | Canvas control instead (`CanvasHeader`). */}
        {!isExpanded && (
          <div className="canvas-pane-corner absolute right-2 top-2 z-10 flex items-center gap-1 rounded-lg bg-raised px-1 shadow-sm">
            {watched !== null && <CanvasMenu appSessionId={appSessionId} canvasId={watched} />}
            <AgentPaneExpand expanded={isExpanded} onToggle={onToggleExpanded} />
          </div>
        )}
        {/* Each state fades in over the last, so the board never cuts in. */}
        <div
          key={state.status}
          className="flex min-h-0 flex-1 flex-col animate-fade-in motion-reduce:animate-none"
        >
          <CanvasBody
            state={state}
            appSessionId={appSessionId}
            // Only the chat's own canvas can be pinned: its turn's lease is there.
            pinnable={namedCanvasId === undefined || namedCanvasId === canvasId}
            interaction={interaction}
            onInteractionChange={setInteraction}
            boardRef={boardRef}
            shownDocument={shownDocument}
            onLeaveBoard={leaveBoard}
            onChoose={chooseCanvas}
            onAttachOwed={attachOwed}
            onRetry={() => {
              dispatch({ type: 'reopened' });
              setReopenCount((count) => count + 1);
            }}
            onOpenSource={handleOpenSource}
            onShowLayers={handleShowLayers}
          />
        </div>
      </div>
      <CanvasSourceSlot
        frame={shownDocument ? null : openSourceFrame(state)}
        canvasId={watched}
        appSessionId={appSessionId}
        onClose={() => {
          const opener = openSourceFrame(state)?.designId;
          dispatch({ type: 'close-source' });
          // The keyboard goes back to the frame whose source was open.
          if (opener)
            requestAnimationFrame(() => {
              boardRef.current?.focusLabel(opener);
            });
        }}
      />
    </div>
  );
}

/** The socket's own state, which `sendIfConnected` reads, as the bridge reports it. */
function transportOpen(): boolean {
  return getRuntimeHealth().transport === 'connected';
}

function CanvasBody({
  state,
  appSessionId,
  pinnable,
  interaction,
  onInteractionChange,
  boardRef,
  shownDocument,
  onLeaveBoard,
  onAttachOwed,
  onChoose,
  onRetry,
  onOpenSource,
  onShowLayers,
}: {
  state: CanvasPaneState;
  appSessionId: string;
  pinnable: boolean;
  interaction: BoardInteraction;
  onInteractionChange: (next: BoardInteraction) => void;
  boardRef: RefObject<CanvasBoardHandle | null>;
  shownDocument: ShownDocument | null;
  onLeaveBoard: (viewport: Viewport) => void;
  onAttachOwed: () => void;
  onChoose: (canvasId: string) => Promise<void>;
  onRetry: () => void;
  onOpenSource: (designId: string) => void;
  onShowLayers: (shown: boolean) => void;
}) {
  const toolsMissing = useStoreSelector((current) =>
    lacksCanvasTools(current.sessions[appSessionId]),
  );
  switch (state.status) {
    case 'opening':
      return <CanvasStatus label="Opening Canvas…" />;
    case 'attaching':
      return <CanvasStatus label="Opening a canvas for this chat…" />;
    case 'attach-recovering':
      return (
        <CanvasPlate title="Check this chat's canvas">
          <CanvasNote>{state.message}</CanvasNote>
          <CanvasAction label="Try again" onClick={onAttachOwed} />
        </CanvasPlate>
      );
    case 'loading':
      return <CanvasStatus label="Loading this canvas…" />;
    case 'failed':
      return (
        <CanvasPlate title="Canvas is not available">
          <CanvasNote>{state.message}</CanvasNote>
          <CanvasAction label="Try again" onClick={onRetry} />
        </CanvasPlate>
      );
    case 'unattached':
      if (shownDocument)
        return (
          <DocumentMount
            appSessionId={appSessionId}
            canvasId={null}
            pinnable={pinnable}
            shown={shownDocument}
          />
        );
      if (toolsMissing) return <CanvasToolsMissing canvasId={null} />;
      return (
        <CanvasEmptyState
          error={state.error}
          outdatedName={state.outdatedName}
          onCreate={onAttachOwed}
          onChoose={onChoose}
        />
      );
    case 'ready':
      return (
        <CanvasBoardMount
          appSessionId={appSessionId}
          snapshot={state.snapshot}
          restoredViewport={state.boardViewport}
          shownDocument={shownDocument}
          onLeaveBoard={onLeaveBoard}
          pinnable={pinnable}
          interaction={interaction}
          onInteractionChange={onInteractionChange}
          boardRef={boardRef}
          onOpenSource={onOpenSource}
          layersOpen={state.layersOpen}
          onShowLayers={onShowLayers}
        />
      );
  }
}
