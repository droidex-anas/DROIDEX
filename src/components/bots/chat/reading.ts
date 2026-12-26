// Which texts open to be read, and where the sheet they open in stands.

/** About what one line of a bubble holds. */
const ROW_CHARS = 60;

const rowsOf = (text: string) =>
  text.split('\n').reduce((rows, line) => rows + Math.ceil(line.trim().length / ROW_CHARS), 0);

/** A line or two has nothing to open. */
export const opensToRead = (text: string) => rowsOf(text) > 3;

/** Where the sheet rests: how much of the chat stays above it, in percent of the chat's height. */
export const REST = { tall: 0, half: 42 } as const;
export type Rest = keyof typeof REST;

/** It comes up as far as its text needs. */
export const firstRest = (text: string): Rest => (rowsOf(text) > 16 ? 'tall' : 'half');

/** Lower than this, letting go closes it. */
const CLOSES_BELOW = 62;
/** How far ahead a throw carries it, in seconds. */
const THROW_S = 0.15;

/** Where it goes when you let go of it, by where your throw would take it; null closes it. */
export function restAfter(above: number, speed: number): Rest | null {
  const landing = above + speed * THROW_S;
  if (landing > CLOSES_BELOW) return null;
  return landing > REST.half / 2 ? 'half' : 'tall';
}
