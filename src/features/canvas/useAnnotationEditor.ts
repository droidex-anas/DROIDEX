// The board's annotation editing: which tool is armed and in what colour, the
// mark selected or being typed into, the one gesture drawing or reshaping a
// mark, and the annotate each finished edit writes. A write is optimistic until
// the change feed answers it (annotationWrites.ts); a refused one is dropped,
// never retried, because the board keeps no local undo stack.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type {
  AnnotationColor,
  AnnotationDraft,
  AnnotateCanvasInput,
  CanvasSnapshot,
  FrameRect,
} from '@droidex/protocol';
import {
  draftBounds,
  draggedDraft,
  extendStroke,
  movedDraft,
  resizedDraft,
  type AnnotationHandle,
  type AnnotationTool,
  type TextDraft,
} from './annotationGeometry';
import {
  AnnotationWriteQueue,
  nextExpectedVersion,
  shownMarks,
  unansweredWrites,
  withoutRefused,
  type ShownMark,
} from './annotationWrites';
import { boardPoint } from './boardCoordinates';
import type { BoardStage } from './boardStage';
import { arrowDirection, nudgeStep, screenToCanvas, type Point } from './canvasGeometry';
import type { BoardInteraction, BoardInteractionEvent } from './canvasState';

import {
  annotationMarkOf,
  annotationShortcut,
  isDeleteKey,
  markFocusOrder,
  markKey,
} from './boardKeys';
import { CanvasRequestError } from './client';

/** Screen pixels a press travels before it draws or moves anything. */
const DRAG_THRESHOLD_PX = 4;

/** What a press on a mark took hold of: the whole mark or one of its handles. */
export type MarkGrip = AnnotationHandle | 'move';

interface AnnotationInputs {
  board: RefObject<HTMLDivElement | null>;
  snapshot: Pick<CanvasSnapshot, 'annotations' | 'annotationsVersion'>;
  /** The live view, which a press is placed through even mid-wheel. */
  stage: BoardStage;
  /**
   * The frames' mode and selection. A mark and frames are never selected
   * together, and arming a tool leaves Interact, since marks are drawn in Select.
   */
  interaction: BoardInteraction;
  dispatch: (event: BoardInteractionEvent) => void;
  onAnnotate: (input: AnnotateCanvasInput) => Promise<unknown>;
  /** Brings a mark the keyboard moved to onto the board. */
  reveal: (rect: FrameRect) => void;
}

type Gesture =
  | {
      kind: 'create';
      tool: AnnotationTool;
      pointerId: number;
      origin: Point;
      originScreen: Point;
      moved: boolean;
      points: Point[];
    }
  | {
      kind: 'edit';
      grip: MarkGrip;
      pointerId: number;
      start: AnnotationDraft;
      origin: Point;
      originScreen: Point;
      moved: boolean;
    };

/** Owns the annotation tools, selection, inline editing, gestures and writes. */
export function useAnnotationEditor({
  board,
  snapshot: { annotations, annotationsVersion },
  stage,
  interaction,
  dispatch,
  onAnnotate,
  reveal,
}: AnnotationInputs) {
  const { mode } = interaction;
  const selectedFrameCount = interaction.selectedFrameIds.length;
  const [tool, setTool] = useState<AnnotationTool | null>(null);
  const [color, setColor] = useState<AnnotationColor>('red');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ draft: TextDraft; isNew: boolean } | null>(null);
  const [live, setLive] = useState<AnnotationDraft | null>(null);
  const [pending, setPending] = useState<AnnotateCanvasInput[]>([]);
  const [error, setError] = useState('');
  const [seen, setSeen] = useState({ mode, selectedFrameCount });
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const writes = useRef<AnnotationWriteQueue | null>(null);

  // Interact, Edit and a picked frame take the board's attention from the marks.
  if (seen.mode !== mode || seen.selectedFrameCount !== selectedFrameCount) {
    setSeen({ mode, selectedFrameCount });
    if (mode !== 'select') setTool(null);
    if (mode !== 'select' || selectedFrameCount > 0) setSelectedId(null);
  }

  const unanswered = unansweredWrites(pending, annotationsVersion);
  const settled = shownMarks(annotations, unanswered);
  const marks = withEdits(settled, editing?.draft ?? live);
  const selected = marks.find((mark) => mark.draft.id === selectedId) ?? null;
  const { order: markOrder, tabStopId } = markFocusOrder(marks, selectedId);

  const latest = useRef({
    marks,
    annotationsVersion,
    unanswered,
    tool,
    color,
    mode,
    selected,
    onAnnotate,
  });
  useLayoutEffect(() => {
    latest.current = {
      marks,
      annotationsVersion,
      unanswered,
      tool,
      color,
      mode,
      selected,
      onAnnotate,
    };
  });

  useEffect(() => {
    setPending((held) => {
      const kept = unansweredWrites(held, annotationsVersion);
      return kept.length === held.length ? held : kept;
    });
  }, [annotationsVersion]);

  // One queue for the board's life, whatever identity onAnnotate has: closing it
  // drops the writes still waiting. A board shows one canvas for its whole life,
  // so the latest onAnnotate always targets the canvas the queue chains on.
  useEffect(() => {
    const queue = new AnnotationWriteQueue(
      (input) => latest.current.onAnnotate(input),
      (refused, failure) => {
        setPending((held) => withoutRefused(held, refused.mutationId));
        setError(annotateFailure(failure));
      },
    );
    writes.current = queue;
    return () => {
      queue.close();
    };
  }, []);

  const write = useCallback((upserts: AnnotationDraft[], deletes: string[]) => {
    const { annotationsVersion: version, unanswered: chained } = latest.current;
    const input: AnnotateCanvasInput = {
      mutationId: crypto.randomUUID(),
      expectedAnnotationsVersion: nextExpectedVersion(version, chained),
      upserts,
      deletes,
    };
    setPending((held) => [...held, input]);
    setError('');
    writes.current?.push(input);
  }, []);

  const toBoard = useCallback(
    (event: { clientX: number; clientY: number }) => {
      const root = board.current;
      const screen = root ? boardPoint(root, { x: event.clientX, y: event.clientY }) : null;
      return screen && { screen, at: screenToCanvas(stage.viewport, screen) };
    },
    [board, stage],
  );

  const cancelGesture = useCallback(() => {
    if (gesture.current === null) return false;
    gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setLive(null);
    return true;
  }, []);

  /** The mark the gesture is drawing or reshaping, at the pointer's last place. */
  const drafted = useCallback(
    (active: Gesture, to: Point): AnnotationDraft | null => {
      if (active.kind === 'edit') {
        const delta = { x: to.x - active.origin.x, y: to.y - active.origin.y };
        return active.grip === 'move'
          ? movedDraft(active.start, delta)
          : resizedDraft(active.start, active.grip, delta);
      }
      const { scale } = stage.viewport;
      if (active.tool === 'draw')
        return active.points.length < 2
          ? null
          : { id: 'drawing', color: latest.current.color, kind: 'path', points: active.points };
      const mark = { id: 'drawing', color: latest.current.color };
      return draggedDraft(active.tool, mark, active.origin, to, scale);
    },
    [stage],
  );

  useEffect(() => {
    let last: Point | null = null;
    const onMove = (event: PointerEvent) => {
      const active = gesture.current;
      const point = active?.pointerId === event.pointerId ? toBoard(event) : null;
      if (!active || !point) return;
      const { screen, at } = point;
      if (!active.moved) {
        const travel = Math.hypot(
          screen.x - active.originScreen.x,
          screen.y - active.originScreen.y,
        );
        if (travel < DRAG_THRESHOLD_PX) return;
        active.moved = true;
      }
      if (active.kind === 'create' && active.tool === 'draw')
        active.points = extendStroke(active.points, at);
      last = at;
      // The preview follows once per animation frame, as frame drags do.
      frame.current ??= requestAnimationFrame(() => {
        frame.current = null;
        if (gesture.current === active && last) setLive(drafted(active, last));
      });
    };
    const finish = (active: Gesture, to: Point) => {
      if (active.kind === 'edit') {
        const moved = active.moved ? drafted(active, to) : null;
        if (moved) write([moved], []);
        return;
      }
      const id = crypto.randomUUID();
      const { color: drawn } = latest.current;
      const view = stage.viewport;
      if (active.tool === 'draw') {
        const points = active.moved ? extendStroke(active.points, to) : active.points;
        if (points.length >= 2) write([{ id, color: drawn, kind: 'path', points }], []);
        return;
      }
      const end = active.moved ? to : null;
      const draft = draggedDraft(active.tool, { id, color: drawn }, active.origin, end, view.scale);
      if (!draft) return;
      // A finished shape hands the board back to Select with it selected.
      setTool(null);
      setSelectedId(id);
      if (draft.kind === 'text' || draft.kind === 'note') setEditing({ draft, isNew: true });
      else write([draft], []);
    };
    const onUp = (event: PointerEvent) => {
      const active = gesture.current;
      if (active?.pointerId !== event.pointerId) return;
      const point = toBoard(event);
      cancelGesture();
      if (event.type === 'pointercancel' || !point) return;
      finish(active, point.at);
    };
    const onBlur = () => {
      cancelGesture();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onBlur);
      cancelGesture();
    };
  }, [cancelGesture, drafted, stage, toBoard, write]);

  const takePointer = (event: React.PointerEvent) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    board.current?.focus({ preventScroll: true });
    setError('');
  };

  /** A press on the drawing surface while a tool is armed. */
  const onSurfacePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    const point = toBoard(event);
    if (event.button !== 0 || gesture.current !== null || !tool || !point) return;
    takePointer(event);
    setSelectedId(null);
    gesture.current = {
      kind: 'create',
      tool,
      pointerId: event.pointerId,
      origin: point.at,
      originScreen: point.screen,
      moved: false,
      points: [point.at],
    };
  };

  /** A press on a mark or one of its handles: selects it and may move or reshape it. */
  const onMarkPointerDown = (id: string, grip: MarkGrip, event: React.PointerEvent) => {
    const point = toBoard(event);
    const mark = marks.find((candidate) => candidate.draft.id === id);
    if (event.button !== 0 || gesture.current !== null || !mark || !point) return;
    takePointer(event);
    if (selectedId !== id) {
      setSelectedId(id);
      dispatch({ type: 'clear' });
    }
    gesture.current = {
      kind: 'edit',
      grip,
      pointerId: event.pointerId,
      start: mark.draft,
      origin: point.at,
      originScreen: point.screen,
      moved: false,
    };
  };

  const editText = (id: string) => {
    const mark = marks.find((candidate) => candidate.draft.id === id);
    if (mark?.draft.kind !== 'text' && mark?.draft.kind !== 'note') return;
    cancelGesture();
    setSelectedId(id);
    setEditing({ draft: mark.draft, isNew: false });
  };

  /** Saves typed text; clearing a mark's text removes the mark. */
  const commitText = (text: string) => {
    if (!editing) return;
    setEditing(null);
    board.current?.focus({ preventScroll: true });
    if (text.trim() !== '') {
      write([{ ...editing.draft, text }], []);
      return;
    }
    setSelectedId(null);
    if (!editing.isNew) write([], [editing.draft.id]);
  };

  const cancelText = () => {
    if (editing?.isNew) setSelectedId(null);
    setEditing(null);
    board.current?.focus({ preventScroll: true });
  };

  const pickTool = useCallback(
    (next: AnnotationTool | null) => {
      cancelGesture();
      setTool(next);
      if (next === null) return;
      setSelectedId(null);
      if (latest.current.mode !== 'select') dispatch({ type: 'escape' });
    },
    [cancelGesture, dispatch],
  );

  const pickColor = useCallback(
    (next: AnnotationColor) => {
      setColor(next);
      const currentSelected = latest.current.selected;
      if (currentSelected && currentSelected.draft.color !== next) {
        write([{ ...currentSelected.draft, color: next }], []);
      }
    },
    [write],
  );

  /** Escape: the gesture first, then the armed tool, then the selected mark. */
  const escape = (): boolean => {
    if (cancelGesture()) return true;
    if (tool !== null) {
      setTool(null);
      return true;
    }
    if (selectedId === null) return false;
    setSelectedId(null);
    return true;
  };

  const focusMark = (id: string) => {
    board.current
      ?.querySelector<SVGElement>(`[data-annotation="${CSS.escape(id)}"]`)
      ?.focus({ preventScroll: true });
  };

  /** The keyboard reached a mark: it is selected, and shown if the board had it out of view. */
  const onFocusMark = (id: string) => {
    const mark = marks.find((candidate) => candidate.draft.id === id);
    if (!mark) return;
    reveal(draftBounds(mark.draft));
    if (selectedId === id) return;
    setSelectedId(id);
    dispatch({ type: 'clear' });
  };

  const runMarkKey = (event: React.KeyboardEvent, id: string): boolean => {
    const mark = marks.find((candidate) => candidate.draft.id === id);
    const key = mark ? markKey(event, markOrder, mark) : null;
    if (!mark || !key) return false;
    if (key.kind === 'focus' && key.id !== id) focusMark(key.id);
    else if (key.kind === 'type') editText(id);
    else if (key.kind === 'nudge') write([movedDraft(mark.draft, key.step)], []);
    else if (key.kind === 'delete') {
      // The keyboard moves on before the mark it is on leaves the board.
      if (key.neighbour) focusMark(key.neighbour);
      else {
        setSelectedId(null);
        board.current?.focus({ preventScroll: true });
      }
      write([], [id]);
    }
    return true;
  };

  /**
   * A tool's letter wherever the board's shortcuts reach; on the board itself,
   * Delete removes the selected mark and the arrows nudge it as they do frames.
   */
  const runKey = (event: React.KeyboardEvent): boolean => {
    const shortcut = annotationShortcut(event);
    if (shortcut) {
      pickTool(shortcut);
      return true;
    }
    const focused = annotationMarkOf(event.target);
    if (focused !== null) return runMarkKey(event, focused);
    if (!selected || event.target !== board.current) return false;
    if (isDeleteKey(event)) {
      setSelectedId(null);
      write([], [selected.draft.id]);
      return true;
    }
    const direction = arrowDirection(event.key);
    if (!direction) return false;
    write([movedDraft(selected.draft, nudgeStep(direction, event.shiftKey))], []);
    return true;
  };

  return {
    tool,
    error,
    pickTool,
    /** A click on empty board lets go of the mark and the frames, and of Interact, Edit or Design. */
    clearSelection: () => {
      setSelectedId(null);
      dispatch({ type: 'clear' });
    },
    escape,
    runKey,
    onSurfacePointerDown,
    /** What the layer draws and the presses it hands back. */
    layer: {
      marks,
      selectedId: selected ? selectedId : null,
      editingId: editing?.draft.id ?? null,
      tabStopId,
      onFocusMark,
      onMarkPointerDown,
      onEditText: editText,
      onCommitText: commitText,
      onCancelText: cancelText,
    },
    /** The toolbar's annotation group. */
    toolbar: {
      tool,
      color: selected?.draft.color ?? color,
      showColors: tool !== null || selected !== null,
      onTool: pickTool,
      onColor: pickColor,
    },
  };
}

/** The settled marks with the one being drawn, moved or typed into put in its place. */
function withEdits(marks: ShownMark[], edit: AnnotationDraft | null): ShownMark[] {
  if (edit === null) return marks;
  const at = marks.findIndex((mark) => mark.draft.id === edit.id);
  if (at < 0) return [...marks, { draft: edit, author: { kind: 'user' } }];
  return marks.map((mark, index) => (index === at ? { ...mark, draft: edit } : mark));
}

function annotateFailure(error: unknown): string {
  if (error instanceof CanvasRequestError && error.code === 'revision_conflict')
    return 'The annotations changed elsewhere, so that edit was dropped.';
  return error instanceof Error && error.message
    ? error.message
    : 'That annotation could not be saved.';
}
