// The frames a hand gesture holds, drawn outside React. React learns only when
// a hold begins and ends, which is when a held frame hides its toolbar and
// takes the grabbing cursor, and keeps drawing each frame where its hold began.
// Every move between draws straight into the page: each held frame's place
// and size, its size chip's text, a translate on the overlays that follow it
// (`data-follows-frame`), and the snap marks, which go to SnapGuides. Letting
// go hands each frame back to where React has it drawn now, so the commit that
// places the frames starts from it, and a style React believes it wrote is never
// left stale.

import { frameSizeLabel, sameRect } from './canvasGeometry';
import type { SnapMarks } from './frameSnap';
import type { FrameRect } from '@droidex/protocol';

export interface HeldFrame {
  designId: string;
  /** Where the hold began, which React keeps the frame drawn at until it ends. */
  from: FrameRect;
  rect: FrameRect;
}

/** Where React has a frame drawn now, or undefined for a frame it no longer draws. */
export type DrawnAt = (designId: string) => FrameRect | undefined;

interface HeldTarget {
  root: HTMLElement;
  sizeText: ChildNode | null;
}

interface HeldFollower {
  element: HTMLElement;
  designId: string;
}

const NOTHING_HELD: readonly string[] = [];
const NO_MARKS: SnapMarks = { guides: [], gaps: [] };

export class HeldFrames {
  private heldIds: readonly string[] = NOTHING_HELD;
  private frames: readonly HeldFrame[] = [];
  private marks: SnapMarks | null = null;
  private board: HTMLElement | null = null;
  /** Cached frame roots and following overlays for the active hold. */
  private targets: Map<string, HeldTarget> | null = null;
  private followers: HeldFollower[] | null = null;
  private followerObserver: MutationObserver | null = null;
  private readonly lastOffsets = new Map<string, string>();
  /** The overlays a move gave a translate, which letting go takes off again. */
  private readonly moved = new Set<HTMLElement>();
  private readonly listeners = new Set<() => void>();
  private readonly markListeners = new Set<() => void>();

  /** The frames held now, by design ID: the same array from a hold's start to its end. */
  readHeld = (): readonly string[] => this.heldIds;

  /** What the held frames snapped on, or null while nothing is held. */
  readMarks = (): SnapMarks | null => this.marks;

  /** Holds `frames`, drawn on `board`, where they are now. */
  hold(board: HTMLElement, frames: readonly HeldFrame[]): void {
    this.stopObservingFollowers();
    this.board = board;
    this.frames = frames;
    this.marks = NO_MARKS;
    this.targets = null;
    this.followers = null;
    this.lastOffsets.clear();
    this.observeFollowers(board);
    this.heldIds = frames.map(({ designId }) => designId);
    this.notify(this.listeners);
    this.notify(this.markListeners);
  }

  /** Draws the held frames where the hand has them now, and what they snapped on. */
  move(frames: readonly HeldFrame[], marks: SnapMarks): void {
    if (this.board === null) return;
    this.frames = frames;
    this.marks = marks;
    this.draw(this.board);
    this.notify(this.markListeners);
  }

  /** Whether React still draws every held frame where its hold began. */
  isDrawnFrom(drawnAt: DrawnAt): boolean {
    return this.frames.every(({ designId, from }) => {
      const rect = drawnAt(designId);
      return rect !== undefined && sameRect(rect, from);
    });
  }

  release(drawnAt: DrawnAt): void {
    if (this.board === null) return;
    this.stopObservingFollowers();
    this.restore(this.board, drawnAt);
    this.board = null;
    this.frames = [];
    this.marks = null;
    this.targets = null;
    this.followers = null;
    this.lastOffsets.clear();
    this.heldIds = NOTHING_HELD;
    this.notify(this.listeners);
    this.notify(this.markListeners);
  }

  /** Calls `listener` as a hold begins and ends; the call returned stops it. */
  subscribe = (listener: () => void): (() => void) => listen(this.listeners, listener);

  /** Calls `listener` whenever the marks change; the call returned stops it. */
  onMarks = (listener: () => void): (() => void) => listen(this.markListeners, listener);

  /** Watches the board during a hold so overlays mounting mid-drag (e.g. agent presence) follow too. */
  private observeFollowers(board: HTMLElement): void {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      this.followers = null;
      if (this.board === board && this.lastOffsets.size > 0) {
        this.shiftFollowers(board);
      }
    });
    observer.observe(board, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-follows-frame'],
    });
    this.followerObserver = observer;
  }

  private stopObservingFollowers(): void {
    this.followerObserver?.disconnect();
    this.followerObserver = null;
  }

  /** Resolves the held frames' DOM roots once per hold. */
  private resolveTargets(board: HTMLElement): Map<string, HeldTarget> {
    if (this.targets) return this.targets;
    const targets = new Map<string, HeldTarget>();
    for (const { designId } of this.frames) {
      const root = frameRoot(board, designId);
      if (root) {
        targets.set(designId, {
          root,
          sizeText: root.querySelector('[data-frame-size-text]')?.firstChild ?? null,
        });
      }
    }
    this.targets = targets;
    return targets;
  }

  /** Resolves following overlays, caching only while a MutationObserver can invalidate them. */
  private resolveFollowers(board: HTMLElement, targets: Map<string, HeldTarget>): HeldFollower[] {
    if (this.followers && this.followerObserver !== null) return this.followers;
    const followers: HeldFollower[] = [];
    for (const element of board.querySelectorAll<HTMLElement>('[data-follows-frame]')) {
      const ids = element.dataset.followsFrame?.split(' ');
      const designId = ids?.find((id) => targets.has(id));
      if (designId !== undefined) followers.push({ element, designId });
    }
    if (this.followerObserver !== null) this.followers = followers;
    return followers;
  }

  private shiftFollowers(board: HTMLElement): void {
    const targets = this.resolveTargets(board);
    for (const { element, designId } of this.resolveFollowers(board, targets)) {
      const offset = this.lastOffsets.get(designId);
      if (offset !== undefined) this.shift(element, offset);
    }
  }

  private draw(board: HTMLElement): void {
    const targets = this.resolveTargets(board);
    this.lastOffsets.clear();
    for (const { designId, from, rect } of this.frames) {
      this.lastOffsets.set(designId, `${String(rect.x - from.x)}px ${String(rect.y - from.y)}px`);
      const target = targets.get(designId);
      if (target) drawRect(target, rect);
    }
    this.shiftFollowers(board);
  }

  private shift(element: HTMLElement, offset: string): void {
    element.style.translate = offset;
    this.moved.add(element);
  }

  private restore(board: HTMLElement, drawnAt: DrawnAt): void {
    for (const element of this.moved) element.style.translate = '';
    this.moved.clear();
    for (const { designId } of this.frames) {
      const target = this.targets?.get(designId);
      const root = target?.root ?? frameRoot(board, designId);
      const rect = drawnAt(designId);
      if (root && rect) {
        drawRect(
          target ?? {
            root,
            sizeText: root.querySelector('[data-frame-size-text]')?.firstChild ?? null,
          },
          rect,
        );
      }
    }
  }

  private notify(listeners: ReadonlySet<() => void>): void {
    for (const listener of listeners) listener();
  }
}

function listen(listeners: Set<() => void>, listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function frameRoot(board: HTMLElement, designId: string): HTMLElement | null {
  return board.querySelector<HTMLElement>(`[data-design-frame="${CSS.escape(designId)}"]`);
}

/**
 * Places the frame by its offsets, never a transform: a transform would make
 * the frame a stacking context, trapping its size chip and corners under any
 * neighbour drawn after it.
 */
function drawRect({ root, sizeText }: HeldTarget, rect: FrameRect): void {
  root.style.left = `${String(rect.x)}px`;
  root.style.top = `${String(rect.y)}px`;
  root.style.width = `${String(rect.width)}px`;
  root.style.height = `${String(rect.height)}px`;
  // The text node React rendered, so its next render still finds and updates it.
  const label = frameSizeLabel(rect);
  if (sizeText && sizeText.nodeValue !== label) sizeText.nodeValue = label;
}
