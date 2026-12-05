// What Alt measures under the pointer, as a design tool does: in Select, from
// the selected frames to the frame under the pointer; in Edit, from the picked
// element to the element under the pointer, or to its frame's edges over the
// frame's empty space, the design's root or the picked element itself. Every
// rect comes from what the board already draws, so measuring asks the guest nothing.

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { pushEscapeLayer } from '../../components/ui/escapeStack';
import { boardPoint } from './boardCoordinates';
import { boundsOf, type PlacedFrame, type Point } from './canvasGeometry';
import type { BoardInteraction } from './canvasState';
import type { PickedOnBoard } from './elementOnBoard';
import { measureBetween } from './measureDistances';
import { isDesignRoot } from './previewDocument';
import type { OverlayStore } from './overlayStore';
import type { FrameRect } from '@droidex/protocol';
import type { GuideMarks } from './snapGuideLayout';
import { isPicked, type HoveredElement } from './useElementHover';

interface Hover {
  hovered: OverlayStore<HoveredElement | null>;
  move: HoverAt;
}

/** Asks what is under a point in a design's own pixels, as a pointer over it does. */
type HoverAt = (designId: string, at: Point) => void;

/** The boxes Alt measures between on the board: the selection's, and what is under the pointer. */
interface Measured {
  from: FrameRect;
  to: FrameRect;
  /** The bottom of `from` trimmed to its frame, which is the box the size chip hangs under. */
  sizedBottom: number;
}

/**
 * The distances Alt shows, read when they are drawn. Both Select's frame sweep
 * and Edit's element sweep live outside React, so holding Alt and moving across
 * the board renders only the guides, never the board.
 */
export interface AltMarks {
  read: () => GuideMarks;
  subscribe: (onChange: () => void) => () => void;
}

const NO_MARKS: GuideMarks = { guides: [], gaps: [] };

export function useHoverMeasurements(
  board: RefObject<HTMLElement | null>,
  drawn: readonly PlacedFrame[],
  interaction: BoardInteraction,
  selected: PickedOnBoard | null,
  hover: Hover,
): AltMarks {
  const latest = useRef({ drawn, interaction, selected, hover });

  const [controller] = useState(() => {
    let held = false;
    let underPointer: string | null = null;
    let activeFrameId: string | null = null;
    let currentMarks: GuideMarks = NO_MARKS;
    let releaseEscape: (() => void) | null = null;
    let stopHover: (() => void) | null = null;
    let hoverSource: OverlayStore<HoveredElement | null> | null = null;
    const listeners = new Set<() => void>();

    const notify = () => {
      for (const listener of listeners) listener();
    };

    const syncEscape = (measuring: boolean) => {
      if (measuring && releaseEscape === null) releaseEscape = pushEscapeLayer(letGo);
      else if (!measuring && releaseEscape !== null) {
        releaseEscape();
        releaseEscape = null;
      }
    };

    const syncHoverSubscription = (source: OverlayStore<HoveredElement | null> | null) => {
      if (hoverSource === source) return;
      stopHover?.();
      stopHover = null;
      hoverSource = source;
      if (source) stopHover = source.subscribe(recompute);
    };

    const recompute = () => {
      const {
        drawn: frames,
        interaction: state,
        selected: pickedElement,
        hover: h,
      } = latest.current;
      const frameId = held ? underPointer : null;
      activeFrameId = frameId;
      let nextMarks: GuideMarks = NO_MARKS;
      let editPicked: PickedOnBoard | null = null;
      if (frameId !== null && state.mode === 'select') {
        nextMarks = marksOf(framesToMeasure(frames, state.selectedFrameIds, frameId));
      } else if (
        frameId !== null &&
        state.mode === 'edit' &&
        pickedElement?.selection.draft.element.designId === frameId
      ) {
        editPicked = pickedElement;
        nextMarks = marksOf(elementsToMeasure(editPicked, h.hovered.read()));
      }
      syncHoverSubscription(editPicked ? h.hovered : null);
      // Shown distances are the topmost thing Escape closes, so no layer under them swallows it.
      syncEscape(editPicked !== null || nextMarks.gaps.length > 0);
      if (nextMarks === currentMarks) return;
      currentMarks = nextMarks;
      notify();
    };

    // What is under a resting pointer may have moved there since it last moved.
    const lookUnder = (root: HTMLElement, pointer: Point) => {
      const hit = document.elementFromPoint(pointer.x, pointer.y);
      underPointer = hit && root.contains(hit) ? frameOf(hit) : null;
      const overlay = hit?.closest<HTMLElement>('[data-canvas-input-overlay]');
      const { interaction: state, hover: h } = latest.current;
      if (state.mode === 'edit' && overlay && underPointer !== null)
        h.move(underPointer, boardPoint(overlay, pointer));
    };

    const letGo = () => {
      if (!held && activeFrameId === null) return;
      held = false;
      recompute();
    };

    const marks: AltMarks = {
      read: () => currentMarks,
      subscribe: (onChange) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      },
    };

    return {
      marks,
      recompute,
      isHeld: () => held,
      press: (root: HTMLElement, pointer: Point | null) => {
        if (pointer) lookUnder(root, pointer);
        held = true;
        recompute();
      },
      letGo,
      over: (next: string | null) => {
        if (underPointer === next) return;
        underPointer = next;
        if (held) recompute();
      },
      dispose: () => {
        stopHover?.();
        stopHover = null;
        hoverSource = null;
        releaseEscape?.();
        releaseEscape = null;
      },
    };
  });

  // Commit the latest props before handlers read them, and refresh marks in place if Alt is held.
  useLayoutEffect(() => {
    latest.current = { drawn, interaction, selected, hover };
    if (controller.isHeld()) controller.recompute();
  }, [controller, drawn, interaction, selected, hover]);

  useEffect(() => {
    const root = board.current;
    if (!root) return undefined;
    let pointer: Point | null = null;
    const onPointerMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    const onPointerOver = (event: PointerEvent) => {
      onPointerMove(event);
      controller.over(frameOf(event.target));
    };
    const onPointerLeave = () => {
      pointer = null;
      controller.over(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt' && !event.repeat) controller.press(root, pointer);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt') controller.letGo();
    };
    root.addEventListener('pointermove', onPointerMove);
    root.addEventListener('pointerover', onPointerOver);
    root.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', controller.letGo);
    return () => {
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerover', onPointerOver);
      root.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', controller.letGo);
      controller.dispose();
    };
  }, [board, controller]);

  return controller.marks;
}

function frameOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>('[data-design-frame]')?.dataset.designFrame ?? null;
}

function framesToMeasure(
  drawn: readonly PlacedFrame[],
  selectedFrameIds: readonly string[],
  hoveredId: string,
): Measured | null {
  if (selectedFrameIds.includes(hoveredId)) return null;
  const selected = boundsOf(
    drawn.filter(({ designId }) => selectedFrameIds.includes(designId)).map(({ rect }) => rect),
  );
  const hovered = drawn.find(({ designId }) => designId === hoveredId)?.rect;
  if (!selected || !hovered) return null;
  return { from: selected, to: hovered, sizedBottom: selected.y + selected.height };
}

function elementsToMeasure(picked: PickedOnBoard, hovered: HoveredElement | null): Measured {
  const { selection, frame, box } = picked;
  const frameId = selection.draft.element.designId;
  const from = inWorld(frame, selection.shown.rect);
  // The size chip hangs under the box trimmed to the frame, not under the element's own.
  const sizedBottom = frame.y + box.top + box.height;
  if (
    hovered?.designId === frameId &&
    !isPicked(selection.draft.element, hovered) &&
    !isDesignRoot(hovered.element)
  )
    return { from, to: inWorld(frame, hovered.element.rect), sizedBottom };
  return { from, to: frame, sizedBottom };
}

function marksOf(measured: Measured | null): GuideMarks {
  if (!measured) return NO_MARKS;
  return {
    guides: [],
    gaps: measureBetween(measured.from, measured.to),
    sizedBottom: measured.sizedBottom,
  };
}

/** An element's box on the board: the sheet lays the design out one pixel to a world unit. */
function inWorld(frame: FrameRect, element: FrameRect): FrameRect {
  return { ...element, x: frame.x + element.x, y: frame.y + element.y };
}
