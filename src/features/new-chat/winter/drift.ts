import { smoothstep } from '../halftone';

// The art is drawn in halftone cells: a 2px dot on a 3px grid.
export const CELL = 3;
export const DOT = 2;

/** The stretch of the ground, in px across, that has to be drawn again. */
export interface Span {
  from: number;
  to: number;
}

export function widen(span: Span, from: number, to: number): void {
  span.from = Math.min(span.from, from);
  span.to = Math.max(span.to, to);
}

/** A surface that snow lies on, one height in px for each cell across it. */
export interface Drift {
  left: number;
  /** Where the surface itself is; heights rise from here. */
  base: number;
  /** The height every column returns to by itself. */
  rest: Float32Array;
  target: Float32Array;
  height: Float32Array;
  /** Nothing on it is moving. */
  level: boolean;
}

// Snow steeper than this between two cells slides down.
const STEEPEST = 2.2;
const SECONDS_TO_LEVEL = 22;
const FOLLOW_RATE = 11;

export function createDrift(left: number, base: number, rest: Float32Array): Drift {
  return { left, base, rest, target: rest.slice(), height: rest.slice(), level: true };
}

function columnAt(drift: Drift, x: number): number {
  return Math.floor((x - drift.left) / CELL);
}

export function isOver(drift: Drift, x: number): boolean {
  const column = columnAt(drift, x);
  return column >= 0 && column < drift.height.length;
}

/** The y of the snow's surface at `x`, or of its nearest end. */
export function surfaceAt(drift: Drift, x: number): number {
  const column = Math.min(drift.height.length - 1, Math.max(0, columnAt(drift, x)));
  return drift.base - drift.height[column];
}

/** Lays a soft heap of snow around `x`. */
export function heap(drift: Drift, x: number, height: number, radius: number): void {
  const { target } = drift;
  drift.level = false;
  const first = Math.max(0, columnAt(drift, x - radius));
  const last = Math.min(target.length - 1, columnAt(drift, x + radius));
  for (let column = first; column <= last; column++) {
    const distance = Math.abs(drift.left + (column + 0.5) * CELL - x) / radius;
    target[column] += height * (1 - smoothstep(0, 1, distance));
  }
}

/** How many whole cells of snow a column shows. */
export function cellsHigh(height: number): number {
  return Math.round(height / CELL);
}

/** Lets the snow slump and settle, and widens `changed` over what looks different. */
export function settle(drift: Drift, seconds: number, changed: Span): void {
  if (drift.level) return;
  const { rest, target, height } = drift;
  const levelled = 1 - Math.exp(-seconds / SECONDS_TO_LEVEL);
  const followed = 1 - Math.exp(-seconds * FOLLOW_RATE);
  drift.level = true;
  for (let column = 0; column < target.length; column++) {
    if (column > 0) {
      const step = target[column] - target[column - 1];
      const slide = Math.sign(step) * Math.max(0, Math.abs(step) - STEEPEST) * 0.25;
      target[column] -= slide;
      target[column - 1] += slide;
    }
    target[column] += (rest[column] - target[column]) * levelled;
    const before = cellsHigh(height[column]);
    height[column] += (target[column] - height[column]) * followed;
    if (cellsHigh(height[column]) !== before) {
      const x = drift.left + column * CELL;
      widen(changed, x, x + CELL);
    }
    if (Math.abs(target[column] - rest[column]) > 0.05) drift.level = false;
  }
}
