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
import { isOpen, type Doing } from './chat/doing';
import { OWN_LOOK } from './ownLook';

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
  return parseBotLook(readAppearance(snapshot), snapshot.botId) ?? OWN_LOOK;
}

export function accentOf(snapshot: BotSnapshot): Accent {
  const saved = readAppearance(snapshot) as { accent?: unknown } | null;
  return ACCENTS.find((accent) => accent === saved?.accent) ?? null;
}

export function nameOf({ profile }: BotSnapshot): string {
  return profile.name ?? BOT_DEFAULT_NAME;
}

/** Who has a chat's page: the bot, or an agent of its. */
export function whoIsAt(chat: string, snapshot: BotSnapshot): string {
  return chat === snapshot.home.activeAppSessionId ? nameOf(snapshot) : 'The agent';
}

/** The welcome ends by saving a look, so until there is one you have not met. */
export function hasMet({ profile }: BotSnapshot): boolean {
  return profile.appearance !== undefined;
}

/** The face it makes while it is at something. Writing to you, it looks down at its words. */
const AT_IT: Record<Doing, BotMood> = {
  thinking: 'thinking',
  searching: 'scouting',
  working: 'working',
  typing: 'working',
};

const GLAD_MS = 60_000;

/** Until when the job it finished last keeps it smiling. */
export function gladUntil({ activity }: BotSnapshot): number {
  const finished = activity.filter(({ status }) => status === 'verified');
  return Math.max(0, ...finished.map(({ changedAt }) => changedAt + GLAD_MS));
}

export function moodOf(snapshot: BotSnapshot, doing: Doing | null, now = Date.now()): BotMood {
  const { paused, decisions, home, activity } = snapshot;
  if (paused || !hasMet(snapshot)) return 'asleep';
  // A question can stay open for days, so what it is at right now shows over it.
  if (doing) return AT_IT[doing];
  if (decisions.some(isOpen)) return 'needs_you';
  if (home.busy) return 'thinking';
  if (now < gladUntil(snapshot)) return 'done';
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
