import { hash, smoothstep } from '../halftone';

export interface Flake {
  x: number;
  y: number;
  /** 0 far away, 1 between, 2 near. */
  depth: 0 | 1 | 2;
  fall: number;
  sway: number;
  phase: number;
  /** Speed the pointer's wind has given it. */
  windX: number;
  windY: number;
}

const AREA_PER_FLAKE = 9500;
const FEWEST = 30;
const MOST = 170;
const FALL_SPEED = [14, 23, 36] as const;
const SWAY = [5, 9, 14] as const;
const WIND_REACH = 120;
// Flakes run this far past the edges before they come in on the other side.
const MARGIN = 12;

function createFlake(index: number, width: number, height: number): Flake {
  const pick = hash(index, 1, 41);
  let depth: Flake['depth'] = 0;
  if (pick > 0.86) depth = 2;
  else if (pick > 0.5) depth = 1;
  return {
    x: hash(index, 2, 41) * width,
    y: hash(index, 3, 41) * height,
    depth,
    fall: FALL_SPEED[depth] * (0.8 + 0.4 * hash(index, 4, 41)),
    sway: SWAY[depth],
    phase: hash(index, 5, 41) * Math.PI * 2,
    windX: 0,
    windY: 0,
  };
}

/** Keeps the flakes already falling and adds or drops some to suit the size. */
export function fitFlakes(flakes: Flake[], width: number, height: number): void {
  const wanted = Math.round(Math.min(MOST, Math.max(FEWEST, (width * height) / AREA_PER_FLAKE)));
  while (flakes.length < wanted) flakes.push(createFlake(flakes.length, width, height));
  flakes.length = wanted;
}

export function stepFlakes(
  flakes: Flake[],
  seconds: number,
  time: number,
  width: number,
  height: number,
): void {
  const calmed = Math.exp(-1.6 * seconds);
  for (const flake of flakes) {
    flake.windX *= calmed;
    flake.windY *= calmed;
    const swaying = flake.sway * 0.45 * Math.cos(time * 0.45 + flake.phase);
    flake.x += (3 + flake.depth * 2 + swaying + flake.windX) * seconds;
    flake.y += (flake.fall + flake.windY) * seconds;
    if (flake.y > height + MARGIN) flake.y -= height + MARGIN * 2;
    if (flake.y < -MARGIN) flake.y = -MARGIN;
    if (flake.x > width + MARGIN) flake.x -= width + MARGIN * 2;
    if (flake.x < -MARGIN) flake.x += width + MARGIN * 2;
  }
}

/** A moving pointer carries the flakes around it along, the near ones most. */
export function stir(flakes: Flake[], x: number, y: number, vx: number, vy: number): void {
  for (const flake of flakes) {
    const distance = Math.hypot(flake.x - x, flake.y - y);
    if (distance > WIND_REACH) continue;
    const share = (1 - smoothstep(0, WIND_REACH, distance)) * (0.05 + 0.03 * flake.depth);
    flake.windX += (vx - flake.windX) * share;
    flake.windY += (vy - flake.windY) * share;
  }
}
