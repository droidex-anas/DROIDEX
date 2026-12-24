import { CELL, surfaceAt, widen } from './drift';
import type { World } from './world';

/** What the lit sign in the snow says at New Year. */
export interface NewYearSign {
  text: string;
  /** To local midnight; 0 once the year has begun. */
  secondsLeft: number;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** The time left on 31 December, then the new year itself. */
export function newYearSign(now: Date): NewYearSign {
  if (now.getMonth() === 0) return { text: String(now.getFullYear()), secondsLeft: 0 };
  const midnight = new Date(now.getFullYear() + 1, 0, 1).getTime();
  const secondsLeft = Math.ceil((midnight - now.getTime()) / 1000);
  const hours = Math.floor(secondsLeft / 3600);
  const minutes = Math.floor(secondsLeft / 60) % 60;
  const seconds = secondsLeft % 60;
  if (secondsLeft <= 10) return { text: String(secondsLeft), secondsLeft };
  const clock = `${pad(minutes)}:${pad(seconds)}`;
  return { text: hours > 0 ? `${String(hours)}:${clock}` : clock, secondsLeft };
}

export function isLastTen(sign: NewYearSign | null): boolean {
  return sign !== null && sign.secondsLeft > 0 && sign.secondsLeft <= 10;
}

// Seven rows of five dots, each row a number whose bits are the dots.
const DIGITS = [
  [14, 17, 17, 17, 17, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [31, 2, 4, 2, 1, 17, 14],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [6, 8, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 2, 12],
];
const COLON = [0, 0, 1, 0, 1, 0, 0];
const DIGIT_COLS = 5;
export const SIGN_ROWS = 7;

export interface Lettering {
  cols: number;
  dots: [col: number, row: number][];
}

/** Digits and colons as dots, every digit equally wide so a clock holds still. */
export function lettering(text: string): Lettering {
  const dots: Lettering['dots'] = [];
  let left = 0;
  for (const char of text) {
    const glyph = char === ':' ? COLON : DIGITS[Number(char)];
    const cols = char === ':' ? 1 : DIGIT_COLS;
    glyph.forEach((bits, row) => {
      for (let col = 0; col < cols; col++)
        if (bits & (1 << (cols - 1 - col))) dots.push([left + col, row]);
    });
    left += cols + 1;
  }
  return { cols: left - 1, dots };
}

export interface SignSpot extends Lettering {
  left: number;
  top: number;
  /** The side of one dot of the lettering, in px. */
  dot: number;
}

// Under this width the sign would run into the trees.
const NARROW = 460;
// The room it keeps under the cards, in px.
const CLEAR = 3 * CELL;

/**
 * Where the sign stands: in the middle, on top of the snow. Where the cards come
 * down that far it sinks in front of the snow, then shrinks, and is left out once
 * it would not stand whole.
 */
export function signSpot(world: World, sign: NewYearSign): SignSpot | null {
  const { width, height, bank } = world;
  const highest = Math.ceil(world.cardsEnd / CELL) * CELL + CLEAR;
  const wanted = width < NARROW ? 1 : isLastTen(sign) ? 3 : 2;
  const dot = CELL * Math.min(wanted, Math.floor((height - highest) / (SIGN_ROWS * CELL)));
  if (dot <= 0) return null;
  const letters = lettering(sign.text);
  const wide = letters.cols * dot;
  const left = Math.round((width - wide) / 2 / CELL) * CELL;
  const foot = Math.min(...[0, 0.5, 1].map((share) => surfaceAt(bank, left + wide * share)));
  const top = Math.max(Math.floor(foot / CELL) * CELL - SIGN_ROWS * dot, highest);
  return { ...letters, left, top, dot };
}

/** Widens `changed` over where the sign stands. */
export function markSign(world: World, sign: NewYearSign): void {
  const spot = signSpot(world, sign);
  if (spot) widen(world.changed, spot.left - CELL, spot.left + spot.cols * spot.dot + CELL);
}
