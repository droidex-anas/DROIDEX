// The bot's chat as one store: what is in the thread, what the bot is doing,
// and its settings. The script decides what happens; the player here plays it
// out over time, one beat after another, the way a person texts.

import { useSyncExternalStore } from 'react';
import { lookFromId, type BotLook, type BotMood, type BotReaction } from '@droidex/protocol';
import { isBotChatOpen } from '../botChatOpen';
import { sameLook } from './curatedLooks';
import { sampleDay } from './sampleDay';
import { reactBot } from '../botReactions';
import {
  MEETING_START,
  respond,
  typingMs,
  type Beat,
  type MeetingFacts,
  type ScriptEvent,
} from './botScript';
import {
  APP_NAMES,
  type ActivityEntry,
  type BotApp,
  type BotFile,
  type ChatItem,
  type CheckIn,
  type NewItem,
  type Tapback,
} from './types';

export const BOT_ID = 'chief-of-staff';
export const DEFAULT_NAME = 'Chief of Staff';
export const DEFAULT_INSTRUCTIONS = 'Ask before you send, merge or delete anything.';

/** The pause between two texts in a row, before the bot starts typing the next. */
const BETWEEN_TEXTS_MS = 250;
/** How long your text sits "Delivered" before the bot reads it. */
const READ_MS = 700;

export type PanelTab = 'activity' | 'files' | 'customize';

export interface BotChatState {
  facts: MeetingFacts;
  items: ChatItem[];
  typing: boolean;
  chips: string[];
  mood: BotMood;
  unread: number;
  /** A question in the chat is waiting for your answer. */
  waitingOnYou: boolean;
  /** When the bot read your latest text; null while it is only delivered. */
  readAt: number | null;
  /** The message your next text replies to. */
  replyTo: string | null;
  look: BotLook;
  /** Looks you built in the Character dialog, newest first. */
  yours: BotLook[];
  name: string;
  activity: ActivityEntry[];
  files: BotFile[];
  connected: BotApp[];
  instructions: string;
  checkIn: CheckIn;
  quietHours: 'off' | 'night';
  panel: { open: boolean; tab: PanelTab };
  dialog: 'character' | 'instructions' | null;
}

type Settable = Omit<BotChatState, 'mood' | 'waitingOnYou'>;

function fresh(): Settable {
  return {
    facts: MEETING_START,
    items: [],
    typing: false,
    chips: [],
    unread: 0,
    readAt: null,
    replyTo: null,
    look: lookFromId(BOT_ID),
    yours: [],
    name: DEFAULT_NAME,
    activity: [],
    files: [],
    connected: [],
    instructions: DEFAULT_INSTRUCTIONS,
    checkIn: 'needs',
    quietHours: 'off',
    panel: { open: false, tab: 'activity' },
    dialog: null,
  };
}

let moodOverride: BotMood | null = null;

function derive(base: Settable): BotChatState {
  const waitingOnYou = base.items.some((item) => item.kind === 'choice' && item.picked === null);
  let mood: BotMood = 'idle';
  if (base.facts.stage === 'asleep') mood = 'asleep';
  else if (moodOverride) mood = moodOverride;
  else if (base.typing) mood = 'working';
  else if (waitingOnYou) mood = 'needs_you';
  return { ...base, mood, waitingOnYou };
}

let state = derive(fresh());
const listeners = new Set<() => void>();

function set(patch: Partial<Settable>) {
  state = derive({ ...state, ...patch });
  listeners.forEach((listener) => {
    listener();
  });
}

let counter = 0;
const nextId = (prefix: string) => `${prefix}-${String(++counter)}`;

function add(item: NewItem) {
  const stamped: ChatItem = { ...item, id: nextId('item'), at: Date.now() };
  const fromBot = !(item.kind === 'text' && item.from === 'you');
  set({
    items: [...state.items, stamped],
    unread: fromBot && !isBotChatOpen() ? state.unread + 1 : state.unread,
  });
  return stamped;
}

// The player: one queue, one timer, so beats never overlap. Besides the
// script's beats it plays one of its own: reading your text.
type Step = Beat | { type: 'read'; itemId: string };
let queue: Step[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let moodTimer: ReturnType<typeof setTimeout> | undefined;
let awaitingCharacter = false;
/** The text the bot read last: its reactions go there, even if you have sent more since. */
let readItemId: string | null = null;

function wait(ms: number, then: () => void) {
  timer = setTimeout(() => {
    timer = undefined;
    then();
  }, ms);
}

/** What a message says, in a line: how long the bot types it, and what a reply quotes. */
export function excerpt(item: NewItem): string {
  switch (item.kind) {
    case 'text':
      return item.text;
    case 'choice':
      return item.prompt;
    case 'checklist':
      return item.intro ?? item.lines.map((line) => line.label).join(' ');
    case 'file':
      return item.name;
    case 'connection':
      return `Connected ${APP_NAMES[item.app]}`;
  }
}

function play() {
  const beat = queue.shift();
  if (!beat) return;
  if (beat.type === 'say') {
    set({ typing: true });
    wait(typingMs(beat.item.kind === 'connection' ? '' : excerpt(beat.item)), () => {
      set({ typing: false });
      add(beat.item);
      if (queue[0]?.type === 'say') wait(BETWEEN_TEXTS_MS, play);
      else play();
    });
    return;
  }
  if (beat.type === 'pause') {
    wait(beat.ms, play);
    return;
  }
  if (beat.type === 'read') {
    readItemId = beat.itemId;
    set({ readAt: Date.now() });
  } else if (beat.type !== 'facts') apply(beat);
  play();
}

/** Each side keeps one reaction on a message: a new one replaces theirs, null takes it back. */
function withTapback(itemId: string, from: 'bot' | 'you', tapback: Tapback | null): ChatItem[] {
  return state.items.map((item) => {
    if (item.id !== itemId) return item;
    const others = (item.tapbacks ?? []).filter((left) => left.from !== from);
    return { ...item, tapbacks: tapback ? [...others, { from, tapback }] : others };
  });
}

/** The script can hold a mood for a while; without a time it holds until the next one. */
function holdMood(mood: BotMood, ms?: number) {
  moodOverride = mood;
  clearTimeout(moodTimer);
  if (ms) {
    moodTimer = setTimeout(() => {
      moodOverride = null;
      set({});
    }, ms);
  }
  set({});
}

function apply(beat: Exclude<Beat, { type: 'say' | 'pause' | 'facts' }>) {
  switch (beat.type) {
    case 'chips':
      set({ chips: beat.chips });
      return;
    case 'mood':
      holdMood(beat.mood, beat.ms);
      return;
    case 'react':
      reactBot(BOT_ID, beat.reaction);
      return;
    case 'activity':
      set({
        activity: [
          ...state.activity,
          { ...beat.entry, id: nextId('activity'), at: Date.now(), itemId: state.items.at(-1)?.id },
        ],
      });
      return;
    case 'file':
      set({
        files: [
          ...state.files,
          { ...beat.file, id: nextId('file'), at: Date.now(), itemId: state.items.at(-1)?.id },
        ],
      });
      return;
    case 'connect':
      if (!state.connected.includes(beat.app)) set({ connected: [...state.connected, beat.app] });
      return;
    case 'open-character':
      awaitingCharacter = true;
      set({ dialog: 'character' });
      return;
    case 'name':
      // A typed name answers the name question, even when you typed before tapping.
      set({
        name: beat.name,
        items: state.items.map((item) =>
          item.kind === 'choice' && item.picked === null ? { ...item, picked: beat.name } : item,
        ),
      });
      return;
    case 'check-in':
      set({ checkIn: beat.checkIn });
      return;
    case 'tapback':
      if (readItemId) set({ items: withTapback(readItemId, 'bot', beat.tapback) });
      return;
  }
}

/** Facts are the script's own memory, so they change at once; everything else plays in turn. */
function enqueue(beats: Step[]) {
  for (const beat of beats) {
    if (beat.type === 'facts')
      state = derive({ ...state, facts: { ...state.facts, ...beat.patch } });
    else queue.push(beat);
  }
  set({});
  if (timer === undefined) play();
}

export function sendBotEvent(event: ScriptEvent): void {
  enqueue(respond(state.facts, event));
}

export function sendText(text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const replyTo = state.replyTo ?? undefined;
  set({ chips: [], replyTo: null, readAt: null });
  const yours = add({ kind: 'text', from: 'you', text: trimmed, replyTo });
  reactBot(BOT_ID, { kind: 'nod' });
  enqueue([
    { type: 'pause', ms: READ_MS },
    { type: 'read', itemId: yours.id },
    ...respond(state.facts, { type: 'send', text: trimmed }),
  ]);
}

/** A suggestion is gone once used, so a second press on its fading button sends nothing. */
export function sendChip(chip: string): void {
  if (state.chips.includes(chip)) sendText(chip);
}

/** How the bot's face takes each reaction you leave on its messages. */
const FEELS: Record<Tapback, BotReaction> = {
  '❤️': { kind: 'hop' },
  '👍': { kind: 'nod' },
  '👎': { kind: 'wince' },
  '😂': { kind: 'hop' },
  '‼️': { kind: 'attend' },
  '❓': { kind: 'glance', direction: 'up' },
};

/** Your reaction on a message; the same one again takes it back. */
export function reactTo(itemId: string, tapback: Tapback): void {
  const item = state.items.find((candidate) => candidate.id === itemId);
  if (!item) return;
  const again = item.tapbacks?.some((left) => left.from === 'you' && left.tapback === tapback);
  set({ items: withTapback(itemId, 'you', again ? null : tapback) });
  if (!again) reactBot(BOT_ID, FEELS[tapback]);
}

export function startReply(itemId: string): void {
  set({ replyTo: itemId });
}

export function cancelReply(): void {
  if (state.replyTo !== null) set({ replyTo: null });
}

export function pickChoice(itemId: string, option: string): void {
  const item = state.items.find((candidate) => candidate.id === itemId);
  if (item?.kind !== 'choice' || item.picked !== null) return;
  set({
    items: state.items.map((candidate) =>
      candidate.id === itemId && candidate.kind === 'choice'
        ? { ...candidate, picked: option }
        : candidate,
    ),
  });
  reactBot(BOT_ID, { kind: 'nod' });
  sendBotEvent({ type: 'pick', option });
}

export function startOver(): void {
  clearTimeout(timer);
  clearTimeout(moodTimer);
  timer = undefined;
  queue = [];
  moodOverride = null;
  awaitingCharacter = false;
  readItemId = null;
  set(fresh());
}

/** Replaces the chat with a lived-in day, for reviewing the design. */
export function loadSampleDay(): void {
  startOver();
  set(sampleDay(Date.now()));
}

export function setPanel(patch: Partial<BotChatState['panel']>): void {
  set({ panel: { ...state.panel, ...patch } });
}

export function openDialog(dialog: BotChatState['dialog']): void {
  // Closing the look picker without saving still answers the meeting's look question.
  if (dialog === null && state.dialog === 'character' && awaitingCharacter) {
    awaitingCharacter = false;
    set({ dialog });
    sendBotEvent({ type: 'character-kept' });
    return;
  }
  set({ dialog });
}

/** A look you built (not picked) joins "Yours", so you can come back to it. */
export function saveCharacter(look: BotLook, name: string, built = false): void {
  const wasAwaiting = awaitingCharacter;
  const newLook = !sameLook(look, state.look);
  awaitingCharacter = false;
  const kept = state.yours.filter((mine) => !sameLook(mine, look));
  set({ look, name, dialog: null, yours: built ? [look, ...kept] : state.yours });
  reactBot(BOT_ID, { kind: 'hop' });
  // The meeting waits on this answer; later, only a new look is worth a text.
  if (wasAwaiting || (newLook && state.facts.stage === 'ready')) {
    sendBotEvent({ type: 'character-saved' });
  }
}

export function saveInstructions(instructions: string): void {
  set({ instructions, dialog: null });
}

export function setCheckIn(checkIn: CheckIn): void {
  set({ checkIn });
}

export function setQuietHours(quietHours: BotChatState['quietHours']): void {
  set({ quietHours });
}

export function connectApp(app: BotApp): void {
  enqueue([
    { type: 'connect', app },
    {
      type: 'activity',
      entry: {
        title: `Connected ${APP_NAMES[app]}`,
        detail: 'Preview connection',
        state: 'done',
        app,
      },
    },
  ]);
}

export function markRead(): void {
  if (state.unread > 0) set({ unread: 0 });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function botChatSnapshot(): BotChatState {
  return state;
}

export function useBotChat(): BotChatState {
  return useSyncExternalStore(subscribe, botChatSnapshot);
}
