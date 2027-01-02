// What only this window knows about the bot's chat: which panel is open, what
// you are replying to. Everything else is the client's (features/bot/bot.ts).

import { useSyncExternalStore } from 'react';
import type { BotDecisionView, BotLook, TranscriptEvent } from '@droidex/protocol';
import type { BotsMessage, TeammatesMessage, YourMessage } from './thread';

/** The face in the chat, the panel and the sidebar: they react as one. */
export const BOT_ID = 'bot';

export type PanelTab = 'activity' | 'files' | 'customize';

export type PanelPage =
  | { kind: 'about' }
  | { kind: 'job'; id: string }
  /** A task the bot could take on. */
  | { kind: 'suggestion'; workspace: string; key: string }
  /** An agent's own chat, for the job it works on. */
  | { kind: 'agent'; id: string; chat: string }
  | { kind: 'browser'; chat: string };

/** What you opened to read over the chat. */
export interface Reading {
  text: string;
  /** The message it is; something you pasted has none of its own. */
  message?: YourMessage | BotsMessage | TeammatesMessage;
  /** The paste it is in what you are writing, while it is there. */
  pasteId?: string;
}

export interface BotUi {
  panel: { open: boolean; tab: PanelTab; page: PanelPage };
  /** The parts of the bot's activity you folded, by title. */
  folded: readonly string[];
  dialog: 'character' | 'instructions' | null;
  /** The chat whose page you took, while it is open in a window of its own. */
  pageWindow: string | null;
  /** When the bot last went to a page, and whether it is still at it. */
  browsing: { since: number; live: boolean } | null;
  /** The app on your Mac the bot last worked in: since when, its steps there, and whether it is still at it. */
  inApp: { since: number; live: boolean; steps: TranscriptEvent[] } | null;
  /** What your next text answers: a message, or a question in your own words. */
  replyTo: string | null;
  reading: Reading | null;
  /** What you answered since the window opened, so it stays where you answered it. */
  settled: BotDecisionView[];
  /** Looks you built in the Character dialog, newest first. */
  yours: BotLook[];
  /** The name and face you picked in the welcome, kept until you finish it. */
  picked: { name: string; look: BotLook } | null;
  /** The welcome is making your choices real, whether or not it still shows. */
  finishing: boolean;
}

let ui: BotUi = {
  panel: { open: false, tab: 'activity', page: { kind: 'about' } },
  folded: [],
  dialog: null,
  pageWindow: null,
  browsing: null,
  inApp: null,
  replyTo: null,
  reading: null,
  settled: [],
  yours: [],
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

// A page of its browser is drawn by the app's own window. Another window says here how to get there.
let openPageElsewhere: ((chat: string) => void) | null = null;

export function openPagesElsewhere(open: (chat: string) => void): () => void {
  openPageElsewhere = open;
  return () => {
    openPageElsewhere = null;
  };
}

/** Whether this window can draw a page of its browser. */
export function drawsPages(): boolean {
  return openPageElsewhere === null;
}

/** Opens a page you took in a window of its own. */
export function openPageWindow(chat: string): void {
  if (openPageElsewhere) openPageElsewhere(chat);
  else setBotUi({ pageWindow: chat });
}

/** Opens the panel on one of its pages. */
export function showPage(page: PanelPage): void {
  if (page.kind === 'browser' && openPageElsewhere) {
    openPageElsewhere(page.chat);
    return;
  }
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

export function read(reading: Reading): void {
  setBotUi({ reading });
}

export function closeReading(): void {
  if (ui.reading !== null) setBotUi({ reading: null });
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
