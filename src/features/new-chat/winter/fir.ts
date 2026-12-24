import { hash, smoothstep } from '../halftone';
import { CELL } from './drift';

export interface FirLight {
  col: number;
  row: number;
  /** When it comes on while the tree lights up, 0 first and 1 last. */
  turn: number;
}

/** A fir's cells, row 0 at its tip. */
interface FirShape {
  cols: number;
  rows: number;
  /** Brightness of the boughs, or -1 outside the tree. */
  boughs: Float32Array;
  /** Brightness of the snow lying there, or 0. */
  snow: Float32Array;
  /** The share of snow left on the tree at which a cell goes bare. */
  clings: Float32Array;
  lights: FirLight[];
}

export interface Fir {
  x: number;
  /** Where the trunk meets the ground. */
  base: number;
  shape: FirShape;
  /** How far the tip leans, in px. */
  lean: number;
  leanSpeed: number;
  /** The share of its snow still on it. */
  cover: number;
  lit: boolean;
  /** How far the lights have come on, 0 to 1. */
  glow: number;
}

const SECONDS_TO_LIGHT = 1.1;
const SECONDS_TO_SNOW_OVER = 45;
// A tree snows over a few cells at a time, so it is seldom drawn again.
const COVER_STEPS = 60;
const TRUNK_SHARE = 0.05;

function tierEdges(count: number): number[] {
  return Array.from({ length: count + 1 }, (_, tier) => Math.pow(tier / count, 0.82));
}

function growShape(heightPx: number, seed: number): FirShape {
  const rows = Math.round(heightPx / CELL);
  const half = Math.round(rows * 0.29);
  const cols = half * 2 + 1;
  const boughs = new Float32Array(cols * rows).fill(-1);
  const snow = new Float32Array(cols * rows);
  const clings = new Float32Array(cols * rows);
  const lights: FirLight[] = [{ col: half, row: 0, turn: 1 }];
  const tiers = Math.max(4, Math.round(rows / 11));
  const edges = tierEdges(tiers);
  const crownRows = rows * (1 - TRUNK_SHARE);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const across = (col - half) / half;
      const index = row * cols + col;
      clings[index] = hash(col, row, seed + 5);
      // Boughs hang lower at their tips.
      const down = row / crownRows - 0.045 * Math.abs(across);
      if (down >= 1 || down < 0) {
        if (Math.abs(col - half) <= Math.max(1, half * 0.07) && down >= 0) boughs[index] = 0.3;
        continue;
      }
      let tier = 0;
      while (tier < tiers - 1 && down >= edges[tier + 1]) tier++;
      const along = (down - edges[tier]) / (edges[tier + 1] - edges[tier]);
      const top = edges[tier] * 0.5;
      const reach = top + (edges[tier + 1] - top) * Math.pow(along, 0.85);
      const ragged = (hash(tier, col < half ? 0 : 1, seed) - 0.5) * 0.1;
      const inside = (reach * (1 + ragged) - Math.abs(across)) * half;
      if (inside < 0) continue;
      const side = 0.5 - across * 0.5;
      boughs[index] = 0.06 + 0.5 * smoothstep(0.15, 1, along) * (0.35 + 0.65 * side);
      // Snow rests along the upper edge of every bough, thicker on one side.
      const thick = 1.4 + 2.2 * hash(tier, Math.floor(col / 3), seed + 1) + side * 1.2;
      const depth = Math.min(thick, reach * half * 0.55);
      const lying = smoothstep(depth, 0, inside) * smoothstep(0.12, 0.45, along);
      if (lying > 0.08) snow[index] = 0.35 + 0.65 * lying;
    }
  }
  for (let tier = 1; tier < tiers; tier++) {
    const reach = edges[tier + 1] * half * 0.86;
    const count = Math.max(2, Math.round((reach * 2) / 4.8));
    for (let place = 0; place < count; place++) {
      const across = count === 1 ? 0 : (place / (count - 1)) * 2 - 1;
      const col = Math.round(half + across * reach + (hash(place, tier, seed + 2) - 0.5) * 2);
      const sag = 0.52 + 0.3 * (1 - across * across);
      const down = edges[tier] + (edges[tier + 1] - edges[tier]) * sag;
      const row = Math.round((down + (0.045 * Math.abs(col - half)) / half) * crownRows);
      if (boughs[row * cols + col] < 0) continue;
      lights.push({ col, row, turn: (1 - down) * 0.85 + 0.1 * hash(place, tier, seed + 3) });
    }
  }
  return { cols, rows, boughs, snow, clings, lights };
}

export function createFir(x: number, base: number, heightPx: number, seed: number): Fir {
  return {
    x,
    base,
    shape: growShape(heightPx, seed),
    lean: 0,
    leanSpeed: 0,
    cover: 1,
    lit: false,
    glow: 0,
  };
}

export function firHeight(fir: Fir): number {
  return fir.shape.rows * CELL;
}

/** The lean grows with height, so the trunk stays put. */
export function leanAtRow(fir: Fir, row: number): number {
  const up = 1 - row / fir.shape.rows;
  return Math.round(fir.lean * up * up);
}

export function firCovers(fir: Fir, x: number, y: number): boolean {
  const { shape } = fir;
  const row = Math.floor((y - fir.base) / CELL) + shape.rows;
  if (row < 0 || row >= shape.rows) return false;
  const col = Math.floor((x - leanAtRow(fir, row) - fir.x) / CELL + shape.cols / 2);
  return col >= 0 && col < shape.cols && shape.boughs[row * shape.cols + col] >= 0;
}

export function strike(fir: Fir, push: number): void {
  fir.leanSpeed += push;
  fir.lit = true;
}

export function isSwaying(fir: Fir): boolean {
  return fir.lean !== 0 || fir.leanSpeed !== 0;
}

/** Sways, lights up and gathers snow again. True when it looks different. */
export function stepFir(fir: Fir, seconds: number): boolean {
  const lean = Math.round(fir.lean);
  const glow = fir.glow;
  const cover = Math.floor(fir.cover * COVER_STEPS);
  fir.leanSpeed += (-190 * fir.lean - 5.5 * fir.leanSpeed) * seconds;
  fir.lean += fir.leanSpeed * seconds;
  if (Math.abs(fir.lean) < 0.4 && Math.abs(fir.leanSpeed) < 4) {
    fir.lean = 0;
    fir.leanSpeed = 0;
  }
  if (fir.lit) fir.glow = Math.min(1, fir.glow + seconds / SECONDS_TO_LIGHT);
  fir.cover = Math.min(1, fir.cover + seconds / SECONDS_TO_SNOW_OVER);
  return (
    Math.round(fir.lean) !== lean ||
    fir.glow !== glow ||
    Math.floor(fir.cover * COVER_STEPS) !== cover
  );
}
