// Every emoji you can react with, how a search finds one, and how the arrow
// keys move over the grid. The list is written by scripts/emoji/build.ts.

import { getLocalStorage } from '../../../lib/localStorage';
import groups from './emoji.json';

export interface Emoji {
  emoji: string;
  name: string;
  /** What finds it besides its name. */
  words: string[];
}

export interface EmojiGroup {
  name: string;
  emoji: Emoji[];
}

export const EMOJI_GROUPS: EmojiGroup[] = groups.map(({ name, emoji }) => ({
  name,
  emoji: emoji.map((line) => {
    const [character, title, words] = line.split('|');
    return { emoji: character, name: title, words: words.split(' ') };
  }),
}));

const ALL = EMOJI_GROUPS.flatMap(({ emoji }) => emoji);

/** Each typed word starts a word of the emoji. Found by name come first, closest first. */
export function findEmoji(query: string): Emoji[] {
  const typed = query.toLowerCase().trim().split(/\s+/);
  const finds = (words: string[]) =>
    typed.every((term) => words.some((word) => word.startsWith(term)));
  const byName: Emoji[] = [];
  const byWord: Emoji[] = [];
  for (const one of ALL) {
    const name = one.name.toLowerCase().split(/[\s-]+/);
    if (finds(name)) byName.push(one);
    else if (finds([...name, ...one.words])) byWord.push(one);
  }
  byName.sort((a, b) => a.name.length - b.name.length);
  return [...byName, ...byWord];
}

const EMOJI_COLUMNS = 8;

const RECENT_KEY = 'droidex-bot-emoji';
const FAVOURITES = ['❤️', '👍', '😂', '🔥', '👀', '🎉', '🙏', '💯'];

function recentEmoji(): string[] {
  return getLocalStorage()?.getItem(RECENT_KEY)?.split(' ') ?? [];
}

/** One row: what you used last, then the ones everybody uses. */
export function suggestedEmoji(): Emoji[] {
  const wanted = new Set([...recentEmoji(), ...FAVOURITES]);
  return [...wanted]
    .flatMap((character) => ALL.find(({ emoji }) => emoji === character) ?? [])
    .slice(0, EMOJI_COLUMNS);
}

export function rememberEmoji(character: string): void {
  const recent = [character, ...recentEmoji().filter((other) => other !== character)];
  try {
    getLocalStorage()?.setItem(RECENT_KEY, recent.slice(0, EMOJI_COLUMNS).join(' '));
  } catch {
    // Storage is full or denied: it is only not suggested next time.
  }
}

/** A line of the picker: a group's name, or a row of emoji and the place of its first one. */
export type GridRow =
  | { kind: 'name'; name: string }
  | { kind: 'emoji'; first: number; emoji: Emoji[] };

export function gridRows(shown: EmojiGroup[]): GridRow[] {
  const rows: GridRow[] = [];
  let first = 0;
  for (const { name, emoji } of shown) {
    rows.push({ kind: 'name', name });
    for (let at = 0; at < emoji.length; at += EMOJI_COLUMNS) {
      const row = emoji.slice(at, at + EMOJI_COLUMNS);
      rows.push({ kind: 'emoji', first, emoji: row });
      first += row.length;
    }
  }
  return rows;
}

/** Where an arrow key goes from the emoji at `place`; null for any other key. */
export function gridStep(rows: GridRow[], place: number, key: string): number | null {
  const lines = rows.filter((row) => row.kind === 'emoji');
  const line = lines.findIndex(({ first, emoji }) => place < first + emoji.length);
  if (line === -1) return null;
  const last = lines[lines.length - 1];
  if (key === 'ArrowLeft') return Math.max(0, place - 1);
  if (key === 'ArrowRight') return Math.min(last.first + last.emoji.length - 1, place + 1);
  const next = { ArrowUp: line - 1, ArrowDown: line + 1 }[key];
  if (next === undefined) return null;
  const target = lines.at(Math.max(0, next));
  if (!target || next < 0) return place;
  return target.first + Math.min(place - lines[line].first, target.emoji.length - 1);
}
