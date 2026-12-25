// What only this window knows about the bot's chat: which panel is open, what
// you are replying to. Everything else is the client's (features/bot/bot.ts).

import { useSyncExternalStore } from 'react';
import type { BotDecisionView, BotLook } from '@droidex/protocol';

/** The face in the chat, the panel and the sidebar: they react as one. */
export const BOT_ID = 'bot';

export type PanelTab = 'activity' | 'files' | 'customize';

export type PanelPage =
  | { kind: 'about' }
  | { kind: 'job'; id: string }
  /** An agent's own chat, for the job it works on. */
  | { kind: 'agent'; id: string; chat: string }
  | { kind: 'browser'; chat: string };

export interface BotUi {
  panel: { open: boolean; tab: PanelTab; page: PanelPage };
  dialog: 'character' | 'instructions' | null;
  /** The chat whose page you took, while it is open in a window of its own. */
  pageWindow: string | null;
  /** When the bot last went to a page, and whether it is still at it. */
  browsing: { since: number; live: boolean } | null;
  /** What your next text answers: a message, or a question in your own words. */
  replyTo: string | null;
  /** What you answered since the window opened, so it stays where you answered it. */
  settled: BotDecisionView[];
  /** Looks you built in the Character dialog, newest first. */
  yours: BotLook[];
  /** What of the welcome covers the whole window. Without it, you meet in the bot's pane. */
  welcome: 'film' | 'steps' | null;
  /** The name and face you picked in the welcome, kept until you finish it. */
  picked: { name: string; look: BotLook } | null;
  /** The welcome is making your choices real, whether or not it still shows. */
  finishing: boolean;
}

let ui: BotUi = {
  panel: { open: false, tab: 'activity', page: { kind: 'about' } },
  dialog: null,
  pageWindow: null,
  browsing: null,
  replyTo: null,
  settled: [],
  yours: [],
  welcome: null,
  picked: null,
  finishing: false,
};
const listeners = new Set<() => void>();

export function setBotUi(patch: Partial<BotUi>): void {
  ui = { ...ui, ...patch };
  listeners.forEach((listener) => {
    listener();
  });
}

export function setPanel(patch: Partial<BotUi['panel']>): void {
  setBotUi({ panel: { ...ui.panel, ...patch } });
}

/** Opens the panel on one of its pages. */
export function showPage(page: PanelPage): void {
  setPanel({ open: true, page });
}

export function closePanel(): void {
  setPanel({ open: false });
}

export function openDialog(dialog: BotUi['dialog']): void {
  setBotUi({ dialog });
}

export function cancelReply(): void {
  if (ui.replyTo !== null) setBotUi({ replyTo: null });
}

export function keepSettled(decision: BotDecisionView): void {
  setBotUi({ settled: [...ui.settled.filter(({ id }) => id !== decision.id), decision] });
}

export function dropSettled(id: string): void {
  setBotUi({ settled: ui.settled.filter((decision) => decision.id !== id) });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readBotUi(): BotUi {
  return ui;
}

export function useBotUi(): BotUi {
  return useSyncExternalStore(subscribe, readBotUi);
}
