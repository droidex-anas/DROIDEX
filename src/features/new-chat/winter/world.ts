import { hash } from '../halftone';
import { CELL, createDrift, settle, surfaceAt, widen, type Drift, type Span } from './drift';
import { createFir, isSwaying, stepFir, type Fir } from './fir';
import { stepFireworks, type Fireworks, createFireworks } from './fireworks';
import { fitFlakes, stepFlakes, type Flake } from './flakes';
import { createPieces, stepPieces, type Pieces } from './pieces';
import type { WinterSeason } from './season';
import type { NewYearSign } from './sign';
import { stepSnowball, type Snowball } from './snowball';

/** Everything in the scene, in px from the page's top left corner. */
export interface World {
  season: WinterSeason;
  width: number;
  height: number;
  time: number;
  bank: Drift;
  /** The hill behind the trees, as heights like the bank's. */
  hill: Float32Array;
  /** Back to front. */
  firs: Fir[];
  /** The top edges of the page's own cards, where snow gathers. */
  ledges: Drift[];
  /** The bottom of the lowest card or words. */
  cardsEnd: number;
  flakes: Flake[];
  pieces: Pieces;
  snowball: Snowball | null;
  fireworks: Fireworks;
  /** Stands in the snow at New Year. */
  sign: NewYearSign | null;
  /** What the ground painter has to draw again. */
  changed: Span;
}

// Ledges are drawn with the falling snow, every frame, so nobody reads this.
const LEDGES_CHANGED: Span = { from: Infinity, to: -Infinity };
// The composer's column: only low trees stand under it.
const COLUMN_WIDTH = 800;

function wave(x: number, seed: number): number {
  return (
    0.6 * Math.sin(x / 210 + seed) + 0.3 * Math.sin(x / 83 + seed * 2.3) + 0.1 * Math.sin(x / 31)
  );
}

function crest(width: number, height: number, lift: number, seed: number): Float32Array {
  const scale = Math.min(1.2, Math.max(0.5, height / 820));
  return Float32Array.from(
    { length: Math.ceil(width / CELL) },
    (_, column) => (lift + lift * 0.3 * wave(column * CELL, seed)) * scale,
  );
}

function plantFirs(width: number, height: number, bank: Drift): Fir[] {
  const gutter = Math.max(0, (width - COLUMN_WIDTH) / 2);
  const tallest = Math.min(height * 0.36, 290);
  const low = Math.min(height * 0.14, 125);
  const spots: { x: number; height: number }[] = [];
  const plant = (fromLeft: boolean, inset: number, size: number) => {
    spots.push({ x: fromLeft ? inset : width - inset, height: Math.max(48, size) });
  };
  // Tall trees fill the gutters, low ones lead in under the column.
  const main = Math.min(tallest, 70 + gutter * 1.25);
  plant(false, gutter * 0.4 + 14, main);
  plant(true, gutter * 0.36 + 10, main * 0.86);
  // Lower on the left, where the suggestions under the composer begin.
  plant(true, gutter + 34, low * 0.5);
  plant(false, gutter + 62, low * 0.76);
  if (gutter > 170) {
    plant(true, gutter * 0.78, main * 0.56);
    plant(false, gutter * 0.86, main * 0.5);
  }
  if (gutter > 300) {
    plant(true, gutter * 0.1, main * 0.6);
    plant(false, gutter * 0.08, main * 0.68);
  }
  return spots
    .sort((a, b) => b.height - a.height)
    .map((spot, index) => {
      const x = Math.round(spot.x / CELL) * CELL;
      const sunk = 4 + spot.height * 0.03 + 4 * hash(index, 3, 9);
      const base = Math.round((surfaceAt(bank, x) + sunk) / CELL) * CELL;
      return createFir(x, base, spot.height, index + 1);
    });
}

export function createWorld(season: WinterSeason): World {
  return {
    season,
    width: 0,
    height: 0,
    time: 0,
    bank: createDrift(0, 0, new Float32Array(1)),
    hill: new Float32Array(1),
    firs: [],
    ledges: [],
    cardsEnd: 0,
    flakes: [],
    pieces: createPieces(),
    snowball: null,
    fireworks: createFireworks(),
    sign: null,
    changed: { from: Infinity, to: -Infinity },
  };
}

// Snow piled up on the old bank stays where it was on the new one.
function keepHeaps(from: Drift, to: Drift): void {
  if (from.level) return;
  const columns = Math.min(from.rest.length, to.rest.length);
  for (let column = 0; column < columns; column++) {
    to.target[column] += from.target[column] - from.rest[column];
    to.height[column] += from.height[column] - from.rest[column];
  }
  to.level = false;
}

/** Lays the scene out for a new size, keeping lit trees lit and snow falling. */
export function resizeWorld(world: World, width: number, height: number): void {
  const { bank: oldBank, firs: oldFirs } = world;
  world.width = width;
  world.height = height;
  world.bank = createDrift(0, Math.ceil(height / CELL) * CELL, crest(width, height, 48, 0.4));
  world.hill = crest(width, height, 74, 3.7);
  world.firs = plantFirs(width, height, world.bank);
  world.firs.forEach((fir, index) => {
    // One tree is already lit, so it is plain that the others can be.
    fir.lit = world.season === 'new-year' || index === 0 || oldFirs[index]?.lit;
    fir.glow = fir.lit ? 1 : 0;
    fir.cover = oldFirs[index]?.cover ?? 1;
  });
  keepHeaps(oldBank, world.bank);
  world.snowball = null;
  fitFlakes(world.flakes, width, height);
  widen(world.changed, 0, width);
}

/** Something is being played with, so the scene draws at the display's own rate. */
export function isLively(world: World): boolean {
  return (
    world.snowball !== null ||
    world.pieces.count > 0 ||
    world.fireworks.rockets.length > 0 ||
    world.firs.some((fir) => isSwaying(fir) || (fir.lit && fir.glow < 1))
  );
}

export function stepWorld(world: World, seconds: number): void {
  world.time += seconds;
  stepFlakes(world.flakes, seconds, world.time, world.width, world.height);
  stepSnowball(world, seconds);
  stepFireworks(world, seconds);
  stepPieces(world.pieces, seconds, (x) => surfaceAt(world.bank, x));
  settle(world.bank, seconds, world.changed);
  for (const ledge of world.ledges) settle(ledge, seconds, LEDGES_CHANGED);
  for (const fir of world.firs) {
    if (!stepFir(fir, seconds)) continue;
    const reach = fir.shape.rows * CELL;
    widen(world.changed, fir.x - reach, fir.x + reach);
  }
}
