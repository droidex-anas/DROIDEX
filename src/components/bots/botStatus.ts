import { useSyncExternalStore } from 'react';
import { BOT_DEFAULT_NAME, type BotLook, type BotMood } from '@droidex/protocol';
import type { AccountUsage } from './accounts';
import { OWN_LOOK } from './ownLook';

/**
 * Who the bot is and how it is doing, for everything that draws its face. Kept
 * apart from the client so the shell can show it without loading that.
 */
export interface BotStatus {
  /** The rest is what the sidecar holds, not what this window remembers. */
  loaded: boolean;
  /** You have been through the welcome. */
  met: boolean;
  name: string;
  /** The chat behind its own, which names its page in the browser. */
  chat: string | undefined;
  look: BotLook;
  mood: BotMood;
  /** What it texted you since you last had its chat open. */
  unread: number;
  /** What is used of your plans, and how much of each the bot may use. */
  usage: AccountUsage[];
  share: number;
}

let status: BotStatus = {
  loaded: false,
  met: false,
  name: BOT_DEFAULT_NAME,
  look: OWN_LOOK,
  chat: undefined,
  mood: 'idle',
  unread: 0,
  usage: [],
  share: 100,
};
const listeners = new Set<() => void>();

export function publishBotStatus(next: BotStatus): void {
  const keys = Object.keys(next) as (keyof BotStatus)[];
  if (keys.every((key) => next[key] === status[key])) return;
  status = next;
  listeners.forEach((listener) => {
    listener();
  });
}

export function readBotStatus(): BotStatus {
  return status;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The chat behind its own, for the shell, which its moods must not render again. */
export function useBotHomeChat(): string | undefined {
  return useSyncExternalStore(subscribe, () => status.chat);
}

export function useBotStatus(): BotStatus {
  return useSyncExternalStore(subscribe, readBotStatus);
}
