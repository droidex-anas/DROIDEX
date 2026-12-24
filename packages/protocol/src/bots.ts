// A bot's face: the parts a user mixes into its look, the moods the runtime
// sets, and the one-off reactions it fires. The sidecar stores a look in the
// bot's bot.json and checks it with parseBotLook; the renderer draws it.
import { isRecord } from './record.js';

export const BOT_SHAPES = ['bloom', 'orb', 'clover', 'peak', 'cloud', 'pebble'] as const;
export const BOT_HUES = ['orange', 'teal', 'blue', 'violet', 'rose', 'amber'] as const;
export const BOT_EYES = ['bean', 'dot', 'round', 'sleepy', 'wide'] as const;
export const BOT_HEAD_EXTRAS = [
  'antenna',
  'sprout',
  'beanie',
  'cap',
  'cat-ears',
  'bunny-ears',
  'headphones',
  'santa-hat',
] as const;
export const BOT_FACE_EXTRAS = ['round-glasses', 'square-glasses', 'blush'] as const;

/**
 * `needs_you` waits on the user; `waiting` waits on anyone or anything else.
 * `scouting` is an unprompted, read-only look around. `stuck` means something
 * is in its way and it is trying another way round, before it asks you.
 */
export const BOT_MOODS = [
  'idle',
  'thinking',
  'working',
  'stuck',
  'scouting',
  'waiting',
  'needs_you',
  'done',
  'asleep',
] as const;

export type BotShape = (typeof BOT_SHAPES)[number];
export type BotHue = (typeof BOT_HUES)[number];
export type BotEyes = (typeof BOT_EYES)[number];
export type BotHeadExtra = (typeof BOT_HEAD_EXTRAS)[number];
export type BotFaceExtra = (typeof BOT_FACE_EXTRAS)[number];
export type BotMood = (typeof BOT_MOODS)[number];

/** Degrees either way the face may lean. */
export const BOT_TILT_LIMIT = 8;

export interface BotLook {
  shape: BotShape;
  hue: BotHue;
  eyes: BotEyes;
  head: BotHeadExtra | null;
  face: BotFaceExtra | null;
  /** Degrees the face leans, so no two bots look the same way. */
  tilt: number;
}

export type BotLookPart = 'shape' | 'hue' | 'eyes' | 'head' | 'face';

export type BotGlanceDirection = 'left' | 'right' | 'up' | 'down';

export type BotReaction =
  | { kind: 'greet' | 'nod' | 'hop' | 'wince' | 'attend' }
  | { kind: 'glance'; direction: BotGlanceDirection };

const HEAD_CHANCE = 0.5;
const FACE_CHANCE = 0.34;
const GLASSES: readonly BotFaceExtra[] = ['round-glasses', 'square-glasses'];

/** A repeatable random source for one id: FNV-1a into mulberry32. */
function seededRandom(seed: string): () => number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(options: readonly T[], random: () => number): T {
  return options[Math.min(options.length - 1, Math.floor(random() * options.length))];
}

// Glasses sit over the eyes, and half-closed sleepy eyes vanish behind them.
function facesFor(eyes: BotEyes): readonly BotFaceExtra[] {
  return eyes === 'sleepy'
    ? BOT_FACE_EXTRAS.filter((face) => !GLASSES.includes(face))
    : BOT_FACE_EXTRAS;
}

function eyesFor(face: BotFaceExtra | null): readonly BotEyes[] {
  return face && GLASSES.includes(face) ? BOT_EYES.filter((eyes) => eyes !== 'sleepy') : BOT_EYES;
}

function pickLook(random: () => number): BotLook {
  const shape = pick(BOT_SHAPES, random);
  const hue = pick(BOT_HUES, random);
  const eyes = pick(BOT_EYES, random);
  const head = random() < HEAD_CHANCE ? pick(BOT_HEAD_EXTRAS, random) : null;
  const face = random() < FACE_CHANCE ? pick(facesFor(eyes), random) : null;
  const tilt = Math.round(random() * BOT_TILT_LIMIT * 2) - BOT_TILT_LIMIT;
  return { shape, hue, eyes, head, face, tilt };
}

/** The look a bot wears until the user customises it: the same for the same id. */
export function lookFromId(botId: string): BotLook {
  return pickLook(seededRandom(botId));
}

export function randomLook(random: () => number = Math.random): BotLook {
  return pickLook(random);
}

/** A different value for one part, keeping every other part as it is. */
export function rerollPart(
  look: BotLook,
  part: BotLookPart,
  random: () => number = Math.random,
): BotLook {
  const others = <T>(options: readonly T[]) => options.filter((option) => option !== look[part]);
  switch (part) {
    case 'shape':
      return { ...look, shape: pick(others(BOT_SHAPES), random) };
    case 'hue':
      return { ...look, hue: pick(others(BOT_HUES), random) };
    case 'eyes':
      return { ...look, eyes: pick(others(eyesFor(look.face)), random) };
    case 'head':
      return { ...look, head: pick(others([null, ...BOT_HEAD_EXTRAS]), random) };
    case 'face':
      return { ...look, face: pick(others([null, ...facesFor(look.eyes)]), random) };
  }
}

function isOneOf<T>(options: readonly T[], value: unknown): value is T {
  return options.some((option) => option === value);
}

function keep<T>(options: readonly T[], stored: unknown, fallback: T): T {
  return isOneOf(options, stored) ? stored : fallback;
}

/**
 * Checks a stored look. A part that is no longer offered is swapped for the
 * one the bot's id would pick, so the rest of its face survives. Returns null
 * when the value is not a look at all.
 */
export function parseBotLook(value: unknown, botId: string): BotLook | null {
  if (!isRecord(value)) return null;
  const fromId = lookFromId(botId);
  const { tilt } = value;
  return {
    shape: keep(BOT_SHAPES, value.shape, fromId.shape),
    hue: keep(BOT_HUES, value.hue, fromId.hue),
    eyes: keep(BOT_EYES, value.eyes, fromId.eyes),
    head: keep([null, ...BOT_HEAD_EXTRAS], value.head, fromId.head),
    face: keep([null, ...BOT_FACE_EXTRAS], value.face, fromId.face),
    tilt:
      typeof tilt === 'number' && Number.isFinite(tilt)
        ? Math.max(-BOT_TILT_LIMIT, Math.min(BOT_TILT_LIMIT, Math.round(tilt)))
        : fromId.tilt,
  };
}
