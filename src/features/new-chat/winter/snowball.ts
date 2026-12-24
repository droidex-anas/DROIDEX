import { CELL, heap, isOver, surfaceAt } from './drift';
import { firCovers, strike, type Fir } from './fir';
import { addPiece } from './pieces';
import type { World } from './world';

export interface Snowball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  /** The pointer holding it, or null once it is thrown. */
  hand: { x: number; y: number } | null;
}

const SMALLEST = 9;
const LARGEST = 19;
const GROWTH = 9;
const GRAVITY = 1500;
const FASTEST = 1700;
// The hand's spring, stiff enough to stay under the pointer and still have weight.
const STIFFNESS = 520;
const DAMPING = 34;

/** Packs a snowball under the pointer. */
export function pickUp(world: World, x: number, y: number): void {
  world.snowball = { x, y, vx: 0, vy: 0, radius: SMALLEST * 0.4, hand: { x, y } };
}

export function carry(world: World, x: number, y: number): void {
  const hand = world.snowball?.hand;
  if (!hand) return;
  hand.x = x;
  hand.y = y;
}

/** Lets go. A plain click tosses it up a little; a flick throws it. */
export function letGo(world: World): void {
  const ball = world.snowball;
  if (!ball?.hand) return;
  ball.hand = null;
  ball.radius = Math.max(SMALLEST, ball.radius);
  const speed = Math.hypot(ball.vx, ball.vy);
  if (speed < 120) {
    ball.vy = -240;
    return;
  }
  const kept = Math.min(1.25, FASTEST / speed);
  ball.vx *= kept;
  ball.vy *= kept;
}

function burst(world: World, ball: Snowball, bounce: number): void {
  const count = Math.round(ball.radius * 3);
  for (let index = 0; index < count; index++) {
    const angle = Math.PI * (1 + (index + 0.5) / count);
    const speed = 80 + Math.random() * 240;
    addPiece(
      world.pieces,
      'snow',
      ball.x + Math.cos(angle) * ball.radius * 0.6,
      ball.y + Math.sin(angle) * ball.radius * 0.6,
      Math.cos(angle) * speed + ball.vx * bounce,
      Math.sin(angle) * speed * 1.1,
      0.5 + Math.random() * 0.7,
    );
  }
  world.snowball = null;
}

function shakeSnowOff(world: World, fir: Fir): void {
  const { shape } = fir;
  const kept = fir.cover * 0.2;
  shape.snow.forEach((snow, index) => {
    if (snow < 0.6 || shape.clings[index] > fir.cover || shape.clings[index] < kept) return;
    if (Math.random() > 0.35) return;
    const col = index % shape.cols;
    const row = Math.floor(index / shape.cols);
    const x = fir.x + (col - shape.cols / 2) * CELL;
    const y = fir.base - (shape.rows - row) * CELL;
    const away = (x - fir.x) * 1.4;
    addPiece(
      world.pieces,
      'snow',
      x,
      y,
      away + (Math.random() - 0.5) * 60,
      -20 - Math.random() * 70,
      0.7 + Math.random() * 0.9,
    );
  });
  fir.cover = kept;
}

function fly(world: World, ball: Snowball, seconds: number): void {
  const before = ball.y;
  ball.vy += GRAVITY * seconds;
  ball.x += ball.vx * seconds;
  ball.y += ball.vy * seconds;

  // Front to back, so the nearest tree takes the hit.
  const fir = world.firs.findLast((each) => firCovers(each, ball.x, ball.y));
  if (fir) {
    const push = Math.sign(ball.vx || fir.x - ball.x || 1) * (90 + Math.abs(ball.vx) * 0.16);
    strike(fir, push);
    shakeSnowOff(world, fir);
    burst(world, ball, 0.15);
    return;
  }
  const foot = ball.y + ball.radius * 0.6;
  const ledge = world.ledges.find(
    (each) => isOver(each, ball.x) && before + ball.radius * 0.6 <= each.base && foot >= each.base,
  );
  const landing = ledge ?? world.bank;
  if (foot >= surfaceAt(landing, ball.x)) {
    heap(landing, ball.x, ball.radius * (ledge ? 1.3 : 2.1), ball.radius * 3);
    burst(world, ball, 0.25);
    return;
  }
  if (ball.x < -60 || ball.x > world.width + 60) world.snowball = null;
}

export function stepSnowball(world: World, seconds: number): void {
  const ball = world.snowball;
  if (!ball) return;
  if (ball.hand) {
    ball.radius = Math.min(LARGEST, ball.radius + (ball.radius < SMALLEST ? 60 : GROWTH) * seconds);
    ball.vx += (STIFFNESS * (ball.hand.x - ball.x) - DAMPING * ball.vx) * seconds;
    ball.vy += (STIFFNESS * (ball.hand.y - ball.y) - DAMPING * ball.vy) * seconds;
    ball.x += ball.vx * seconds;
    ball.y += ball.vy * seconds;
    return;
  }
  // Small steps, so a fast ball cannot pass through a tree.
  const steps = Math.ceil((Math.hypot(ball.vx, ball.vy) * seconds) / 8) || 1;
  for (let step = 0; step < steps && world.snowball; step++) fly(world, ball, seconds / steps);
}
