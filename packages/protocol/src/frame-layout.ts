// Where frames go when the board, or an agent, aligns or distributes them: the
// same placement for one selection whoever asks.

import type { FrameRect } from './canvas-state.js';

/** The box every rect sits inside, or null when there is nothing to frame. */
export function boundsOf(rects: readonly FrameRect[]): FrameRect | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The edge or axis an align brings a selection onto (spec §4). */
export type AlignEdge = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';

/**
 * Aligns every rect to the selection's own bounds, returned in the order they
 * were given so a caller can zip them back with their design IDs. Align moves
 * frames; it never resizes them.
 */
export function alignRects(rects: readonly FrameRect[], edge: AlignEdge): FrameRect[] {
  const bounds = boundsOf(rects);
  if (!bounds) return [];
  return rects.map((rect) => {
    switch (edge) {
      case 'left':
        return { ...rect, x: bounds.x };
      case 'centerX':
        return { ...rect, x: bounds.x + (bounds.width - rect.width) / 2 };
      case 'right':
        return { ...rect, x: bounds.x + bounds.width - rect.width };
      case 'top':
        return { ...rect, y: bounds.y };
      case 'centerY':
        return { ...rect, y: bounds.y + (bounds.height - rect.height) / 2 };
      case 'bottom':
        return { ...rect, y: bounds.y + bounds.height - rect.height };
    }
  });
}

export type DistributeAxis = 'horizontal' | 'vertical';

/**
 * Spaces the rects between the outermost two so every gap is equal, which is
 * the only distribution that reads as even when the frames differ in size.
 * Fewer than three rects, or rects that already overflow their own bounds, are
 * returned unchanged.
 */
export function distributeRects(rects: readonly FrameRect[], axis: DistributeAxis): FrameRect[] {
  const spread = [...rects];
  if (spread.length < 3) return spread;
  const horizontal = axis === 'horizontal';
  const span = (rect: FrameRect) => (horizontal ? rect.width : rect.height);
  const start = (rect: FrameRect) => (horizontal ? rect.x : rect.y);

  const ordered = spread
    .map((rect, index) => ({ rect, index }))
    .sort((a, b) => start(a.rect) - start(b.rect));
  const first = ordered.at(0)?.rect;
  const last = ordered.at(-1)?.rect;
  if (!first || !last) return spread;
  const covered = spread.reduce((total, rect) => total + span(rect), 0);
  const gap = (start(last) + span(last) - start(first) - covered) / (spread.length - 1);
  if (gap < 0) return spread;

  let edge = start(first);
  for (const { rect, index } of ordered) {
    spread[index] = horizontal ? { ...rect, x: edge } : { ...rect, y: edge };
    edge += span(rect) + gap;
  }
  return spread;
}
