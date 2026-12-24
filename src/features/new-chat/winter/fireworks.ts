import { hash } from '../halftone';
import { surfaceAt } from './drift';
import { addPiece, stepPieces } from './pieces';
import { isLastTen, lettering, SIGN_ROWS } from './sign';
import type { World } from './world';

interface Rocket {
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  age: number;
  climb: number;
  shape: BurstShape;
  size: number;
}

/** Light a burst throws on the snow under it. */
export interface Flash {
  x: number;
  strength: number;
}

type BurstShape = 'bloom' | 'ring' | 'willow' | 'mark' | 'year';
// What a click sends up, in turn.
const SHAPES: readonly BurstShape[] = ['bloom', 'ring', 'willow', 'mark'];

export interface Fireworks {
  rockets: Rocket[];
  flashes: Flash[];
  /** The harness mark as points around its middle, -1 to 1. */
  mark: readonly (readonly [number, number])[];
  launched: number;
  shows: number;
  nextShow: number;
  /** Seconds left of the show that greets the year. */
  greeting: number;
}

// Drag stops a spark this share of its first speed away from the middle.
const TRAVEL = 1 / 2.4;
// The year in the sky: how far apart its dots are, and the sparks in each.
const YEAR_DOT = 9;
const YEAR_SPARKS = [
  [-2, -2],
  [2, -2],
  [-2, 2],
  [2, 2],
];

export function createFireworks(): Fireworks {
  return { rockets: [], flashes: [], mark: [], launched: 0, shows: 0, nextShow: 1.2, greeting: 0 };
}

function launch(world: World, toX: number, toY: number, size: number, shape: BurstShape): void {
  const fromX = toX + (hash(world.fireworks.launched, world.fireworks.shows, 5) - 0.5) * 70;
  const fromY = surfaceAt(world.bank, fromX);
  const climb = 0.35 + Math.max(0, fromY - toY) / 1500;
  world.fireworks.rockets.push({
    x: fromX,
    y: fromY,
    fromX,
    fromY,
    toX,
    toY,
    age: 0,
    climb,
    shape,
    size,
  });
}

/** Sends up a firework that opens where the page was clicked. */
export function launchAt(world: World, x: number, y: number): void {
  const { fireworks } = world;
  launch(world, x, y, 1, SHAPES[fireworks.launched % SHAPES.length]);
  fireworks.launched++;
}

function spark(world: World, rocket: Rocket, dx: number, dy: number, life: number, hot: boolean) {
  const reach = rocket.size / TRAVEL;
  addPiece(
    world.pieces,
    hot ? 'ember' : 'spark',
    rocket.toX,
    rocket.toY,
    dx * reach,
    dy * reach,
    life,
  );
}

function open(world: World, rocket: Rocket): void {
  const { mark, flashes } = world.fireworks;
  flashes.push({ x: rocket.toX, strength: rocket.size });
  if (rocket.shape === 'mark' && mark.length > 0) {
    for (const [dx, dy] of mark)
      spark(world, rocket, dx * 62, dy * 62, 1.9 + Math.random() * 0.3, false);
    return;
  }
  if (rocket.shape === 'year' && world.sign) {
    const { cols, dots } = lettering(world.sign.text);
    for (const [col, row] of dots) {
      const dx = (col - (cols - 1) / 2) * YEAR_DOT;
      const dy = (row - (SIGN_ROWS - 1) / 2) * YEAR_DOT;
      for (const [x, y] of YEAR_SPARKS)
        spark(world, rocket, dx + x, dy + y, 1.7 + Math.random() * 0.4, false);
    }
    return;
  }
  const count = Math.round(110 * Math.sqrt(rocket.size));
  for (let index = 0; index < count; index++) {
    // Even spacing around a ball, seen from the side.
    const angle = index * 2.39996;
    const lift = 1 - (2 * (index + 0.5)) / count;
    const round = rocket.shape === 'ring' ? 1 : Math.sqrt(1 - lift * lift);
    const inner = rocket.shape === 'ring' && index % 3 === 0;
    const reach = (inner ? 50 : 108) * (0.94 + Math.random() * 0.12);
    const life = rocket.shape === 'willow' ? 1.8 + Math.random() * 0.8 : 1 + Math.random() * 0.5;
    const dx = Math.cos(angle) * round * reach;
    const dy = Math.sin(angle) * round * reach;
    spark(world, rocket, dx, dy, life, inner || index % 5 === 0);
  }
}

/** One open firework, for a page that keeps still. */
export function holdFirework(world: World, x: number, y: number): void {
  world.pieces.count = 0;
  launchAt(world, x, y);
  const [rocket] = world.fireworks.rockets.splice(0);
  open(world, rocket);
  world.fireworks.flashes = [];
  stepPieces(world.pieces, 0.45, () => world.height);
}

/** Greets the new year: its number over the page, then a full sky for `seconds`. */
export function greetYear(world: World, seconds: number): void {
  const { fireworks } = world;
  fireworks.greeting = seconds;
  fireworks.shows = 0;
  fireworks.nextShow = 0.2;
}

// Big ones, but to the sides: the middle stays readable.
function greet(world: World, turn: number): void {
  const { width, height, fireworks } = world;
  if (turn === 0) {
    launch(world, width / 2, height * 0.085, 1, 'year');
    fireworks.nextShow = 0.9;
    return;
  }
  const inset = width * (0.06 + 0.16 * hash(turn, 2, 83));
  const x = turn % 2 === 0 ? inset : width - inset;
  const y = height * (0.1 + 0.34 * hash(turn, 3, 83));
  launch(world, x, y, 0.55 + 0.45 * hash(turn, 4, 83), SHAPES[turn % SHAPES.length]);
  fireworks.nextShow = 0.5 + 0.6 * hash(turn, 1, 83);
}

/** Now and then a small one goes up far off, to one side of the page. */
function show(world: World, seconds: number): void {
  const { fireworks } = world;
  const greeting = fireworks.greeting > 0;
  fireworks.greeting = Math.max(0, fireworks.greeting - seconds);
  fireworks.nextShow -= seconds;
  if (fireworks.nextShow > 0 || isLastTen(world.sign)) return;
  const turn = fireworks.shows++;
  if (greeting) {
    greet(world, turn);
    return;
  }
  fireworks.nextShow = 5 + 4 * hash(turn, 1, 61);
  const inset = world.width * (0.05 + 0.1 * hash(turn, 2, 61));
  const x = turn % 2 === 0 ? inset : world.width - inset;
  const y = world.height * (0.16 + 0.24 * hash(turn, 3, 61));
  launch(world, x, y, 0.5, turn % 3 === 2 ? 'ring' : 'bloom');
}

export function stepFireworks(world: World, seconds: number): void {
  if (world.season !== 'new-year') return;
  const { fireworks } = world;
  show(world, seconds);
  for (const rocket of fireworks.rockets) {
    rocket.age += seconds;
    const climbed = 1 - Math.pow(1 - Math.min(1, rocket.age / rocket.climb), 2.2);
    rocket.x = rocket.fromX + (rocket.toX - rocket.fromX) * climbed;
    rocket.y = rocket.fromY + (rocket.toY - rocket.fromY) * climbed;
    addPiece(world.pieces, 'ember', rocket.x, rocket.y, 0, 20, 0.28);
    if (rocket.age >= rocket.climb) open(world, rocket);
  }
  fireworks.rockets = fireworks.rockets.filter((rocket) => rocket.age < rocket.climb);
  for (const flash of fireworks.flashes) flash.strength *= Math.exp(-2.6 * seconds);
  fireworks.flashes = fireworks.flashes.filter((flash) => flash.strength > 0.03);
}
