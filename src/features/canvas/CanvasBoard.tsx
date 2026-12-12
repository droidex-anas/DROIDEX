// The board: one transformed world layer holding the frames and the toolbars
// that stand over a selection, the keyboard commands over it, and the board's
// own tools along its bottom (BoardControls.tsx). What a tool could not do is an
// error toast for as long as it holds.

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import type {
  AnnotateCanvasInput,
  ArrangeFramesInput,
  CanvasFrame,
  CanvasSnapshot,
} from '@droidex/protocol';
import { dismissToast, pushToast } from '../../lib/toast';
import { DrawSurface } from './AnnotationLayer';
import { AnnotationTools } from './AnnotationTools';
import { boardCommands } from './boardCommands';
import { BoardControls, type ColumnToggle } from './BoardControls';
import { BoardOverlays } from './BoardOverlays';
import { BoardWorld } from './BoardWorld';
import { useBoardAnnouncer } from './boardAnnouncer';
import type { HistoryStep } from './boardHistory';
import { onBoardKeyDown } from './boardKeyDown';
import {
  frameNearestView,
  framesInBand,
  visibleDesignIds,
  type PlacedFrame,
  type Point,
  type Viewport,
} from './canvasGeometry';
import type { BoardInteraction } from './canvasState';
import type { CanvasPresence, LandedWrites } from './canvasPresence';
import { DesignPickPrompt } from './DesignPickPrompt';
import type { PreviewSelections } from './DesignPreview';
import { useDemandedPreviews } from './previewDemand';
import { pickedOnBoard } from './elementOnBoard';
import { ELEMENT_PANEL_COVER_PX, ElementColumn } from './ElementColumn';
import type { FrameActions } from './FrameToolbar';
import type { PreviewRuns } from './previewRuns';
import { useCanvasMotion } from './useCanvasMotion';
import type { ReadSource } from './useChangeTours';
import { RubberBand } from './RubberBand';
import { SelectionToolbar } from './SelectionToolbar';
import { StageSnapGuides } from './SnapGuides';
import { useAnnotationEditor } from './useAnnotationEditor';
import { useBoardGestures } from './useBoardGestures';
import { useBoardPreviews } from './useBoardPreviews';
import { useBoardToastPlacement } from './useBoardToastPlacement';
import { useBoardViewport } from './useBoardViewport';
import { useDesignPicker, type DesignPins } from './useDesignPicker';
import type { ElementEditor } from './useElementEditor';
import { useFrameFocus } from './useFrameFocus';
import { useFrameRemoval } from './useFrameRemoval';
import { useHoverMeasurements } from './useHoverMeasurements';
import { useInteractionDispatch } from './useInteractionDispatch';

export interface CanvasBoardHandle {
  /** Centers the acknowledged frame and gives keyboard focus to the board. */
  focusFrame: (frameId: string) => void;
  /** Selects the acknowledged frame and pans it into view; the keyboard stays where it is. */
  showFrame: (frameId: string) => void;
  /** Hands keyboard focus back to a frame's label, as a closing source panel does. */
  focusLabel: (frameId: string) => void;
  /** The frame nearest the view's centre, on screen or not, or undefined on an empty board. */
  frameNearView: () => string | undefined;
}

export interface CanvasBoardProps {
  ref?: Ref<CanvasBoardHandle>;
  snapshot: CanvasSnapshot;
  /**
   * The one layout write the board makes, for a released gesture as much as for
   * a nudge, an align or a distribute. `CanvasBoardMount` binds it to
   * `CanvasClient.arrangeFrames` for this canvas, each write a step of its history.
   */
  onArrangeFrames: (input: ArrangeFramesInput) => Promise<unknown>;
  /** The one annotation write, bound to `CanvasClient.annotate` for this canvas. */
  onAnnotate: (input: AnnotateCanvasInput) => Promise<unknown>;
  /** The preview each shown frame is running, which every tool that asks a guest reaches. */
  runs: PreviewRuns;
  /**
   * Edit's element editor over `runs`, kept beside the board so the layers
   * panel picks and outlines the same elements the board does.
   */
  editor: ElementEditor;
  /** Deletes frames from this canvas (`FrameRemovals.remove`); true once they are gone. */
  onRemoveFrames: (frames: CanvasFrame[]) => Promise<boolean>;
  /** ⌘Z and its kin on the board or the element panel; false when there is no step. */
  onHistory: (step: HistoryStep) => boolean;
  /**
   * One frame's live preview of `revisionId`, mounted only while it holds a
   * slot, reporting to the board's element editor through `selections`.
   */
  renderPreview: (
    frame: CanvasFrame,
    revisionId: string,
    selections: PreviewSelections,
  ) => ReactNode;
  /** Mode and selection, so the toolbar and the Layers panel read the same values. */
  interaction: BoardInteraction;
  onInteractionChange: (next: BoardInteraction) => void;
  presence: CanvasPresence;
  writes: LandedWrites;
  /** One revision's source, bound to `CanvasClient.source.read` for this canvas. */
  readSource: ReadSource;
  onOpenSource?: (designId: string) => void;
  /** The frames tagged in the chat's next prompt. */
  pinnedIds?: ReadonlySet<string>;
  /** Tags frames in the chat's next prompt, or untags them; absent where frames cannot be tagged. */
  onTagFrames?: (designIds: readonly string[]) => void;
  /** What Design points the chat's next prompt at; absent where it cannot, as frames cannot be tagged. */
  design?: DesignPins;
  /** What the selected frame's toolbar does to the canvas. */
  frameActions: FrameActions;
  /** Where the board was left for a document; it reopens there instead of fitting. */
  restoredViewport?: Viewport;
  /** Hands the viewport over as the board unmounts, so Back from a document can restore it. */
  onLeave?: (viewport: Viewport) => void;
  /** The Layers toggle and the toolbar's Components tool; absent where no chat column shows those tabs. */
  column?: ColumnToggle;
  /** Opens Import from Figma; absent where the board cannot take new frames. */
  onImportFigma?: () => void;
}

export function CanvasBoard({
  ref,
  snapshot,
  onArrangeFrames,
  onAnnotate,
  runs,
  editor,
  onRemoveFrames,
  onHistory,
  renderPreview,
  interaction,
  onInteractionChange,
  presence,
  writes,
  readSource,
  onOpenSource,
  pinnedIds,
  onTagFrames,
  design,
  frameActions,
  restoredViewport,
  onLeave,
  column,
  onImportFigma,
}: CanvasBoardProps) {
  const motion = useCanvasMotion();
  const board = useRef<HTMLDivElement>(null);
  const frames = useMemo(() => snapshot.frames.filter(({ hidden }) => !hidden), [snapshot.frames]);
  // The frames the board opened with are simply there; later ones arrive.
  const [openedWith] = useState(() => new Set(frames.map((frame) => frame.designId)));

  // Edit's element panel floats over the board's right edge, so fit, zoom,
  // focus and the toasts keep to the part it leaves.
  const panelInset = interaction.mode === 'edit' ? ELEMENT_PANEL_COVER_PX : 0;
  const view = useBoardViewport(board, frames, motion, restoredViewport, panelInset);
  const { fitTo, stage } = view;
  // What the callbacks the gesture machine holds read, since they cannot close
  // over the render that registered them. Filled in below, once the rects the
  // board actually draws are known.
  const latest = useRef<PlacedFrame[]>([]);
  const canDesign = design !== undefined;
  const dispatch = useInteractionDispatch(interaction, onInteractionChange, frames, canDesign);

  const pickBand = useCallback(
    (origin: Point, current: Point, additive: boolean) => {
      dispatch({
        type: 'pick-band',
        designIds: framesInBand(latest.current, stage.viewport, origin, current),
        additive,
      });
    },
    [dispatch, stage],
  );

  const annotation = useAnnotationEditor({
    board,
    snapshot,
    stage,
    interaction,
    dispatch,
    onAnnotate,
    reveal: view.reveal,
  });

  const picker = useDesignPicker({
    frames,
    runs,
    active: interaction.mode === 'design',
    design,
  });

  const gestures = useBoardGestures({
    board,
    frames,
    stage,
    mode: interaction.mode,
    selectedFrameIds: interaction.selectedFrameIds,
    onStart: () => {
      view.takeOver();
      // A hand that lands just after a wheel starts from the view it sees.
      view.settle();
    },
    onEnd: view.settle,
    onPan: view.panByScreen,
    onEmptyClick: annotation.clearSelection,
    onBand: pickBand,
    onArrangeFrames,
  });

  const { scale } = view.viewport;
  const { rectFor } = gestures;
  // Where every frame is drawn, which is what the queries below measure and
  // what a finished placement starts from.
  const drawn: PlacedFrame[] = useMemo(
    () => frames.map((frame) => ({ designId: frame.designId, rect: rectFor(frame) })),
    [frames, rectFor],
  );
  latest.current = drawn;

  const { focusedId, order, tabStopId, focusFrame, showFrame, focusLabel, onFocusLabel } =
    useFrameFocus({
      board,
      frames,
      drawn,
      selectedFrameIds: interaction.selectedFrameIds,
      dispatch,
      fitTo,
      reveal: view.reveal,
      rectFor: gestures.rectFor,
    });

  const removeSelection = useFrameRemoval({
    board,
    canvasId: snapshot.canvasId,
    frames,
    order,
    interaction,
    dispatch,
    focusLabel,
    onRemoveFrames,
  });

  useEffect(
    () => () => {
      onLeave?.(stage.viewport);
    },
    [onLeave, stage],
  );

  const viewSize = view.size;
  useImperativeHandle(
    ref,
    () => ({
      focusFrame,
      showFrame,
      focusLabel,
      frameNearView: () => frameNearestView(latest.current, stage.viewport, viewSize),
    }),
    [focusFrame, showFrame, focusLabel, stage, viewSize],
  );

  const selected = useMemo(() => pickedOnBoard(drawn, editor.selection), [drawn, editor.selection]);
  const measured = useHoverMeasurements(board, drawn, interaction, selected, editor.hover);
  // The frames under Edit's panel stay loaded, so entering Edit unloads none.
  const visible = useMemo(
    () => visibleDesignIds(drawn, view.viewport, view.box),
    [drawn, view.viewport, view.box],
  );
  const demanded = useDemandedPreviews(snapshot.canvasId);
  const previews = useBoardPreviews(frames, visible, interaction, renderPreview, {
    selections: editor.selections,
    demanded,
  });
  const announcement = useBoardAnnouncer({
    frames: snapshot.frames,
    shown: previews.shown,
    selectedFrameIds: interaction.selectedFrameIds,
    focusedId,
    scale,
  });

  const overlayCapture = useOverlayCapture(interaction.mode !== 'interact', view.scrolling);

  const commands = boardCommands({
    interaction,
    frames,
    drawn,
    dispatch,
    canDesign,
    dropTool: () => {
      annotation.pickTool(null);
    },
    fitTo,
    zoomTo: view.zoomTo,
    stepZoom: view.stepZoom,
    place: gestures.place,
  });
  type BoardCommands = ReturnType<typeof boardCommands>;
  const latestCommands = useRef(commands);
  useLayoutEffect(() => {
    latestCommands.current = commands;
  });
  const controlCommands = useMemo(
    () => ({
      setMode: (mode: Parameters<BoardCommands['setMode']>[0]) => {
        latestCommands.current.setMode(mode);
      },
      zoom: (command: Parameters<BoardCommands['zoom']>[0]) => {
        latestCommands.current.zoom(command);
      },
      align: (edge: Parameters<BoardCommands['align']>[0]) => {
        latestCommands.current.align(edge);
      },
      distribute: (axis: Parameters<BoardCommands['distribute']>[0]) => {
        latestCommands.current.distribute(axis);
      },
    }),
    [],
  );
  const { toolbar } = annotation;
  useBoardToastPlacement(board, panelInset, toolbar.showColors);
  const annotationTools = useMemo(
    () => (
      <AnnotationTools
        tool={toolbar.tool}
        color={toolbar.color}
        showColors={toolbar.showColors}
        onTool={toolbar.onTool}
        onColor={toolbar.onColor}
      />
    ),
    [toolbar.tool, toolbar.color, toolbar.showColors, toolbar.onTool, toolbar.onColor],
  );
  const boardError = gestures.layoutError || annotation.error || editor.error || picker.error;
  useEffect(() => {
    if (boardError === '') return undefined;
    const shown = pushToast(boardError, 'error', 0);
    return () => {
      dismissToast(shown);
    };
  }, [boardError]);
  const focusBoard = useCallback(() => {
    board.current?.focus({ preventScroll: true });
  }, []);

  return (
    // Edit's element panel lies over the board as its sibling rather than its
    // child, so its wheel, presses and keys stay its own and the board keeps
    // its whole width: nothing on the board moves as the panel comes and goes.
    <div className="relative h-full min-h-0 w-full">
      <div
        ref={board}
        data-testid="canvas-board"
        data-board-mode={interaction.mode}
        data-cursor={gestures.cursor}
        tabIndex={0}
        aria-label="Design board"
        className="canvas-board relative isolate h-full min-h-0 w-full overflow-clip bg-bg outline-none focus-visible:ring-1.5 focus-visible:ring-inset focus-visible:ring-focus-ring"
        style={{ touchAction: 'none' }}
        onPointerDown={gestures.onBackgroundPointerDown}
        onPointerUp={(event) => {
          gestures.endGesture(event, true);
        }}
        onPointerCancel={(event) => {
          gestures.endGesture(event, false);
        }}
        onLostPointerCapture={(event) => {
          gestures.endGesture(event, false);
        }}
        onKeyDown={(event) => {
          onBoardKeyDown(event, {
            interaction,
            order,
            dispatch,
            cancel: () =>
              gestures.cancel() || annotation.escape() || editor.clear() || picker.clear(),
            annotationKey: annotation.runKey,
            editKey: editor.runKey,
            zoom: commands.zoom,
            setMode: commands.setMode,
            holdSpace: () => {
              gestures.holdSpace(true);
            },
            pan: (delta) => {
              view.takeOver();
              view.panByScreen(delta);
              view.settle();
            },
            nudge: commands.nudge,
            removeSelection,
            history: onHistory,
            focusBoard,
            focusLabel,
            tagFrames: onTagFrames,
          });
        }}
        onKeyUp={(event) => {
          if (event.key === ' ') gestures.holdSpace(false);
        }}
        onBlur={gestures.onBlur}
      >
        <BoardWorld
          canvasId={snapshot.canvasId}
          frames={frames}
          drawn={drawn}
          stage={stage}
          viewport={view.viewport}
          size={view.size}
          scale={scale}
          motion={motion}
          openedWith={openedWith}
          visible={visible}
          interaction={interaction}
          dispatch={dispatch}
          held={gestures.held}
          presence={presence}
          capturePointer={overlayCapture}
          previews={previews}
          editor={editor}
          pinnedIds={pinnedIds}
          frameActions={frameActions}
          tabStopId={tabStopId}
          focusBoard={focusBoard}
          onOpenSource={onOpenSource}
          onTagFrames={onTagFrames}
          onDelete={removeSelection}
          onHold={gestures.onFramePointerDown}
          onResize={commands.resize}
          onDesignPress={picker.press}
          onFocusLabel={onFocusLabel}
        >
          <BoardOverlays
            frames={frames}
            drawn={drawn}
            visible={visible}
            scale={scale}
            motion={motion}
            presence={presence}
            writes={writes}
            runs={runs}
            readSource={readSource}
            selected={selected}
            path={editor.path}
            hovered={editor.hover.hovered}
            componentOf={picker.componentOf}
            picks={picker.outlines}
            interaction={interaction}
            marks={annotation.layer}
            pointerTaken={annotation.tool !== null || gestures.spaceHeld}
          />
          {interaction.mode === 'select' && (
            <SelectionToolbar
              drawn={drawn}
              selectedFrameIds={interaction.selectedFrameIds}
              viewport={view.viewport}
              size={view.size}
              held={gestures.held}
              motion={motion}
              onAlign={controlCommands.align}
              onDistribute={controlCommands.distribute}
            />
          )}
        </BoardWorld>

        {annotation.tool && (
          <DrawSurface
            passThrough={gestures.spaceHeld}
            onPointerDown={annotation.onSurfacePointerDown}
          />
        )}
        <RubberBand band={gestures.band} />
        <StageSnapGuides held={gestures.held} measured={measured} stage={stage} />
        {picker.prompt && (
          <DesignPickPrompt
            {...picker.prompt}
            drawn={drawn}
            stage={stage}
            size={view.size}
            motion={motion}
            focusBoard={focusBoard}
          />
        )}

        <BoardControls
          stage={stage}
          mode={interaction.mode}
          hasSelection={interaction.selectedFrameIds.length > 0}
          hasFrames={frames.length > 0}
          canDesign={canDesign}
          onMode={controlCommands.setMode}
          onZoom={controlCommands.zoom}
          onZoomTo={view.zoomTo}
          focusBoard={focusBoard}
          annotationTools={annotationTools}
          column={column}
          onImportFigma={onImportFigma}
        />

        <p role="status" className="sr-only">
          {announcement}
        </p>
      </div>
      <ElementColumn
        editor={editor}
        frames={frames}
        editing={interaction.mode === 'edit'}
        onHistory={onHistory}
        onLeave={focusBoard}
      />
    </div>
  );
}

/**
 * Spec §4: the overlay's hit-test flip waits for an arriving wheel gesture to
 * go quiet and then for the frame that paints it, so it is committed before
 * any later input is read against it.
 */
function useOverlayCapture(capturePointer: boolean, scrolling: boolean): boolean {
  const [overlayCapture, setOverlayCapture] = useState(capturePointer);
  useEffect(() => {
    if (overlayCapture === capturePointer || scrolling) return undefined;
    const frame = requestAnimationFrame(() => {
      setOverlayCapture(capturePointer);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [capturePointer, overlayCapture, scrolling]);
  return overlayCapture;
}
