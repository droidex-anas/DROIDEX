import { calm, ditherLevel, falloff } from '../halftone';
import { CELL, cellsHigh, DOT, type Drift } from './drift';
import type { WinterPalette } from './palette';
import type { World } from './world';

const FLAKE_ALPHA = [0.4, 0.68, 0.8] as const;
// How much of the scene shows right behind the greeting and the composer.
const CALM_FLOOR = 0.16;

// How far along the snow a firework's light reaches, and how many cells into it.
const FLASH_REACH = 300;
const FLASH_ROWS = 14;

function quiet(world: World, x: number, y: number): number {
  return calm(x / world.width, y / world.height, world.width / world.height, CALM_FLOOR);
}

function paintFlakes(context: CanvasRenderingContext2D, world: World): void {
  for (const flake of world.flakes) {
    context.globalAlpha = FLAKE_ALPHA[flake.depth] * quiet(world, flake.x, flake.y);
    const { x, y } = flake;
    context.fillRect(x, y, DOT, DOT);
    if (flake.depth < 2) continue;
    context.globalAlpha *= 0.6;
    context.fillRect(x - CELL, y, DOT, DOT);
    context.fillRect(x + CELL, y, DOT, DOT);
    context.fillRect(x, y - CELL, DOT, DOT);
    context.fillRect(x, y + CELL, DOT, DOT);
  }
}

function paintPieces(
  context: CanvasRenderingContext2D,
  world: World,
  palette: WinterPalette,
): void {
  const { pool, count } = world.pieces;
  for (const kind of ['snow', 'spark', 'ember'] as const) {
    context.fillStyle = kind === 'snow' ? palette.flake : palette[kind];
    for (let index = 0; index < count; index++) {
      const piece = pool[index];
      if (piece.kind !== kind) continue;
      const left = 1 - piece.age / piece.life;
      context.globalAlpha = Math.min(1, left * 1.8);
      context.fillRect(piece.x, piece.y, DOT, DOT);
      if (kind === 'snow') continue;
      context.globalAlpha *= 0.45;
      context.fillRect(piece.x - piece.vx * 0.035, piece.y - piece.vy * 0.035, DOT, DOT);
    }
  }
}

/** The light an opening firework throws on the snow under it. */
function paintFlashes(
  context: CanvasRenderingContext2D,
  world: World,
  palette: WinterPalette,
): void {
  const { bank, fireworks } = world;
  context.fillStyle = palette.spark;
  context.globalAlpha = 1;
  for (const flash of fireworks.flashes) {
    const first = Math.max(0, Math.floor((flash.x - FLASH_REACH) / CELL));
    const last = Math.min(bank.height.length, Math.ceil((flash.x + FLASH_REACH) / CELL));
    for (let col = first; col < last; col++) {
      const x = col * CELL;
      const reached = flash.strength * falloff(Math.abs(x - flash.x), FLASH_REACH, 1.4);
      const crest = bank.base - cellsHigh(bank.height[col]) * CELL;
      for (let row = 0; row < FLASH_ROWS; row++) {
        const light = reached * (1 - row / FLASH_ROWS);
        if (ditherLevel(light, 1, col, row) > 0) context.fillRect(x, crest + row * CELL, DOT, DOT);
      }
    }
  }
}

function paintSnowball(
  context: CanvasRenderingContext2D,
  world: World,
  palette: WinterPalette,
): void {
  const ball = world.snowball;
  if (!ball) return;
  const { x, y, radius } = ball;
  context.globalAlpha = 1;
  context.fillStyle = palette.canvas;
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
  const reach = Math.ceil(radius / CELL);
  for (let row = -reach; row <= reach; row++) {
    for (let col = -reach; col <= reach; col++) {
      const distance = (Math.hypot(col, row) * CELL) / radius;
      if (distance > 1) continue;
      // Lit from the upper left, like the trees.
      const facing = (-col - row) / (reach * 2);
      const tone = palette.dark
        ? 0.62 + 0.4 * facing
        : 0.2 + 0.42 * distance * distance - 0.3 * facing;
      const level = ditherLevel(tone, palette.ball.length, col & 7, row & 7);
      if (level === 0) continue;
      context.fillStyle = palette.ball[level - 1];
      context.fillRect(x + col * CELL - 1, y + row * CELL - 1, DOT, DOT);
    }
  }
}

function paintLedge(context: CanvasRenderingContext2D, ledge: Drift, palette: WinterPalette): void {
  if (ledge.level) return;
  const [crest, under] = palette.dark ? [3, 2] : [2, 1];
  for (let col = 0; col < ledge.height.length; col++) {
    const cells = cellsHigh(ledge.height[col]);
    for (let row = 0; row < cells; row++) {
      context.fillStyle = palette.ball[row === cells - 1 ? crest : under];
      context.fillRect(ledge.left + col * CELL, ledge.base - (row + 1) * CELL, DOT, DOT);
    }
  }
}

/** Everything that moves by itself: falling snow, loose pieces and the snowball. */
export function paintAir(
  context: CanvasRenderingContext2D,
  world: World,
  palette: WinterPalette,
  scale: number,
): void {
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, world.width, world.height);
  context.globalAlpha = 1;
  for (const ledge of world.ledges) paintLedge(context, ledge, palette);
  context.fillStyle = palette.flake;
  paintFlakes(context, world);
  paintFlashes(context, world, palette);
  paintPieces(context, world, palette);
  paintSnowball(context, world, palette);
}
