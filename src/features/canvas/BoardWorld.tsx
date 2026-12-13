// The board's world layer: every frame, placed in canvas space under the one
// transform that pans and zooms the board, with the overlays drawn over them in
// the same space. The transform is the stage's to write, so a pan or a zoom
// moves the layer without rendering it.

import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { BoardStage } from './boardStage';
import type { PlacedFrame, Point, Viewport } from './canvasGeometry';
import { showsFrameTools, type BoardInteraction, type BoardInteractionEvent } from './canvasState';
import type { CanvasPresence } from './canvasPresence';
import { DesignFrame, type DesignFrameProps } from './DesignFrame';
import type { FrameActions } from './FrameToolbar';
import type { HeldFrames } from './heldFrames';
import type { CanvasFrame } from '@droidex/protocol';
import { toolbarRoom } from './toolbarPlacement';
import type { useBoardPreviews } from './useBoardPreviews';
import type { ElementEditor } from './useElementEditor';

interface BoardWorldProps extends Pick<
  DesignFrameProps,
  | 'canvasId'
  | 'scale'
  | 'motion'
  | 'capturePointer'
  | 'onOpenSource'
  | 'onTagFrames'
  | 'onDelete'
  | 'onHold'
  | 'onResize'
  | 'onDesignPress'
  | 'onFocusLabel'
> {
  frames: CanvasFrame[];
  /** Where each of `frames` is drawn, in the same order. */
  drawn: PlacedFrame[];
  /** The live view, which places the layer. */
  stage: BoardStage;
  /** Where the view last settled, which a frame toolbar is placed for. */
  viewport: Viewport;
  /** The part of the board no panel covers, which a frame toolbar keeps to. */
  size: Point;
  /** The frames the board opened with, which are simply there; later ones arrive. */
  openedWith: ReadonlySet<string>;
  visible: string[];
  interaction: BoardInteraction;
  dispatch: (event: BoardInteractionEvent) => void;
  /** The frames a hand gesture holds, which it draws where the hand has them. */
  held: HeldFrames;
  presence: CanvasPresence;
  previews: ReturnType<typeof useBoardPreviews>;
  editor: ElementEditor;
  pinnedIds?: ReadonlySet<string>;
  frameActions: FrameActions;
  /** The one frame the Tab key reaches. */
  tabStopId: string | null | undefined;
  focusBoard: () => void;
  /** The overlays, drawn over the frames. */
  children: ReactNode;
}

export function BoardWorld({
  canvasId,
  frames,
  drawn,
  stage,
  viewport,
  size,
  scale,
  motion,
  openedWith,
  visible,
  interaction,
  dispatch,
  held,
  presence,
  capturePointer,
  previews,
  editor,
  pinnedIds,
  frameActions,
  tabStopId,
  focusBoard,
  onOpenSource,
  onTagFrames,
  onDelete,
  onHold,
  onResize,
  onDesignPress,
  onFocusLabel,
  children,
}: BoardWorldProps) {
  const heldIds = useSyncExternalStore(held.subscribe, held.readHeld, held.readHeld);
  // Only which frame the hover is in, so a hover moving within one renders no frame.
  const { hovered } = editor.hover;
  const hoveredFrameId = () => hovered.read()?.designId ?? null;
  const hoveredId = useSyncExternalStore(hovered.subscribe, hoveredFrameId, hoveredFrameId);
  const pickedDesignId = editor.selection?.draft.element.designId ?? null;
  const handlers = useFrameHandlers({
    dispatch,
    editor,
    focusBoard,
    onDelete,
    onHold,
    onResize,
    onDesignPress,
    onFocusLabel,
    onTagFrames,
  });
  return (
    <div ref={stage.attach} className="absolute left-0 top-0" style={{ transformOrigin: '0 0' }}>
      <BoardFrames
        canvasId={canvasId}
        frames={frames}
        drawn={drawn}
        viewport={viewport}
        size={size}
        scale={scale}
        motion={motion}
        openedWith={openedWith}
        visible={visible}
        interaction={interaction}
        heldIds={heldIds}
        hoveredId={hoveredId}
        pickedDesignId={pickedDesignId}
        presence={presence}
        capturePointer={capturePointer}
        previews={previews}
        pinnedIds={pinnedIds}
        frameActions={frameActions}
        tabStopId={tabStopId}
        onOpenSource={onOpenSource}
        canTag={onTagFrames !== undefined}
        handlers={handlers}
      />
      {children}
    </div>
  );
}

interface BoardFramesProps extends Pick<
  BoardWorldProps,
  | 'canvasId'
  | 'frames'
  | 'drawn'
  | 'viewport'
  | 'size'
  | 'scale'
  | 'motion'
  | 'openedWith'
  | 'visible'
  | 'interaction'
  | 'presence'
  | 'capturePointer'
  | 'previews'
  | 'pinnedIds'
  | 'frameActions'
  | 'tabStopId'
  | 'onOpenSource'
> {
  heldIds: readonly string[];
  hoveredId: string | null;
  pickedDesignId: string | null;
  canTag: boolean;
  handlers: FrameHandlers;
}

/**
 * The frames list, memoized on its own so overlay updates (such as element
 * outline changes while scrubbing styles) skip re-checking every frame.
 */
const BoardFrames = memo(function BoardFrames({
  canvasId,
  frames,
  drawn,
  viewport,
  size,
  scale,
  motion,
  openedWith,
  visible,
  interaction,
  heldIds,
  hoveredId,
  pickedDesignId,
  presence,
  capturePointer,
  previews,
  pinnedIds,
  frameActions,
  tabStopId,
  onOpenSource,
  canTag,
  handlers,
}: BoardFramesProps) {
  const visibleSet = useMemo(() => new Set(visible), [visible]);
  const selectedSet = useMemo(
    () => new Set(interaction.selectedFrameIds),
    [interaction.selectedFrameIds],
  );
  const heldSet = useMemo(() => new Set(heldIds), [heldIds]);
  const releasedSet = useMemo(() => new Set(previews.released), [previews.released]);
  const multiSelect = interaction.selectedFrameIds.length > 1;
  return (
    <>
      {frames.map((frame, index) => (
        <DesignFrame
          key={frame.designId}
          canvasId={canvasId}
          frame={frame}
          rect={drawn[index].rect}
          scale={scale}
          motion={motion}
          arriving={!openedWith.has(frame.designId)}
          visible={visibleSet.has(frame.designId)}
          mode={interaction.mode}
          selected={selectedSet.has(frame.designId)}
          multiSelect={multiSelect}
          toolbarRoom={
            showsFrameTools(interaction, frame.designId)
              ? toolbarRoom(viewport, drawn, [frame.designId], size)
              : null
          }
          interacted={interaction.interactedFrameId === frame.designId}
          held={heldSet.has(frame.designId)}
          worker={presence.get(frame.designId)?.agent}
          capturePointer={capturePointer}
          shownRevisionId={previews.shown.get(frame.designId) ?? null}
          preview={previews.preview(frame)}
          released={releasedSet.has(frame.designId)}
          onExitInteract={handlers.onExitInteract}
          onOpenSource={onOpenSource}
          tagged={pinnedIds?.has(frame.designId) ?? false}
          onTagFrames={canTag ? handlers.onTagFrames : undefined}
          actions={frameActions}
          onDelete={handlers.onDelete}
          onHold={handlers.onHold}
          onResize={handlers.onResize}
          onPick={handlers.onPick}
          onInteract={handlers.onInteract}
          onPickElement={handlers.onPickElement}
          onDesignPress={handlers.onDesignPress}
          onHoverElement={handlers.onHoverElement}
          onEditEnter={handlers.onEditEnter}
          elementPicked={pickedDesignId === frame.designId}
          elementHovered={hoveredId === frame.designId}
          tabStop={frame.designId === tabStopId}
          onFocusLabel={handlers.onFocusLabel}
        />
      ))}
    </>
  );
});

type FrameHandlers = Pick<
  DesignFrameProps,
  | 'onDelete'
  | 'onHold'
  | 'onResize'
  | 'onPick'
  | 'onInteract'
  | 'onPickElement'
  | 'onDesignPress'
  | 'onHoverElement'
  | 'onEditEnter'
  | 'onFocusLabel'
  | 'onExitInteract'
  | 'onTagFrames'
>;

/**
 * The frames' handlers, the same functions for the board's life: DesignFrame
 * is memoized, so a handler made anew each render would draw every frame again.
 * Each calls what the latest render passed.
 */
function useFrameHandlers(
  inputs: Pick<
    BoardWorldProps,
    | 'dispatch'
    | 'editor'
    | 'focusBoard'
    | 'onDelete'
    | 'onHold'
    | 'onResize'
    | 'onDesignPress'
    | 'onFocusLabel'
    | 'onTagFrames'
  >,
): FrameHandlers {
  const latest = useRef(inputs);
  useLayoutEffect(() => {
    latest.current = inputs;
  });
  return useMemo((): FrameHandlers => {
    const now = () => latest.current;
    return {
      onDelete: () => {
        now().onDelete();
      },
      onHold: (frame, handle, event) => {
        now().onHold(frame, handle, event);
      },
      onResize: (frame, size) => {
        now().onResize(frame, size);
      },
      onPick: (frame, additive) => {
        now().dispatch({ type: 'pick', designId: frame.designId, additive });
      },
      onInteract: (frame) => {
        now().dispatch({ type: 'interact', designId: frame.designId });
      },
      onPickElement: (frame, at) => {
        now().editor.pick(frame.designId, at);
      },
      onDesignPress: (frame) => now().onDesignPress(frame),
      onHoverElement: (frame, at) => {
        const { hover } = now().editor;
        if (at) hover.move(frame.designId, at);
        else hover.clear();
      },
      onEditEnter: (frame) => {
        now().editor.enter(frame.designId);
      },
      onFocusLabel: (frame) => {
        now().onFocusLabel(frame);
      },
      onTagFrames: (designIds) => {
        now().onTagFrames?.(designIds);
      },
      onExitInteract: () => {
        now().dispatch({ type: 'escape' });
        now().focusBoard();
      },
    };
  }, []);
}
