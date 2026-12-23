import {
  BOT_DEFAULT_NAME,
  parseBotLook,
  type BotLogin,
  type BotLook,
  type BotMood,
  type BotSnapshot,
} from '@droidex/protocol';
import { shortModelName } from '../ModelIcon';
import { ACCENTS, type Accent } from './accents';
import { harnessOf, shareReached } from './accounts';
import { CURATED_LOOKS } from './chat/curatedLooks';
import { isOpen } from './chat/thread';

/** `profile.appearance` is a free string; the bot's look and the chat's accent are kept in it as JSON. */
export function appearanceOf(look: BotLook, accent: Accent): string {
  return JSON.stringify({ ...look, accent });
}

function readAppearance({ profile }: BotSnapshot): unknown {
  try {
    return JSON.parse(profile.appearance ?? 'null');
  } catch {
    return null;
  }
}

export function lookOf(snapshot: BotSnapshot): BotLook {
  return parseBotLook(readAppearance(snapshot), snapshot.botId) ?? CURATED_LOOKS[0];
}

export function accentOf(snapshot: BotSnapshot): Accent {
  const saved = readAppearance(snapshot) as { accent?: unknown } | null;
  return ACCENTS.find((accent) => accent === saved?.accent) ?? null;
}

export function nameOf({ profile }: BotSnapshot): string {
  return profile.name ?? BOT_DEFAULT_NAME;
}

/** The welcome ends by saving a look, so until there is one you have not met. */
export function hasMet({ profile }: BotSnapshot): boolean {
  return profile.appearance !== undefined;
}

export function moodOf(snapshot: BotSnapshot): BotMood {
  const { paused, decisions, home, activity } = snapshot;
  if (paused || !hasMet(snapshot)) return 'asleep';
  if (decisions.some(isOpen)) return 'needs_you';
  if (home.busy) return 'thinking';
  if (shareReached(snapshot)) return 'stuck';
  // Its agents are on it, or an account has to free up: either way it waits.
  if (activity.some(({ status }) => status === 'running' || status === 'waiting')) return 'waiting';
  if (home.waiting) return 'waiting';
  return 'idle';
}

/** A model by the name its harness gives it. */
export function modelNameOf({ customize }: BotSnapshot, login: BotLogin, modelId: string): string {
  const model = harnessOf(customize, login.provider)?.models.find(({ id }) => id === modelId);
  return shortModelName(model?.displayName ?? modelId);
}
