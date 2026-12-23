// The bot's chat as one store: what is in the thread, what the bot is doing,
// and its settings. The script decides what happens; the player here plays it
// out over time, one beat after another, the way a person texts.

import { useSyncExternalStore } from 'react';
import type { BotLook, BotMood, BotReaction } from '@droidex/protocol';
import { isBotChatOpen } from '../botChatOpen';
import { CURATED_LOOKS, sameLook } from './curatedLooks';
import { sampleDay } from './sampleDay';
import { reactBot } from '../botReactions';
import { BOT_AGENTS, type BotAgent } from '../kit/botAgents';
import type { BotDelegation, BotHomeSettings } from '../kit/contract';
import { respond, typingMs, type Beat, type ScriptEvent } from './botScript';
import { hear, introduce, isAnswer, noteOn, type Newcomer } from './introduction';
import type { ActivityEntry, BotFile, ChatItem, ItemOf, NewItem, Tapback } from './types';
import { pause } from './workFlows';

export const BOT_ID = 'bot';

/** The pause between two texts in a row, before the bot starts typing the next. */
const BETWEEN_TEXTS_MS = 250;
/** How long your text sits "Delivered" before the bot reads it. */
const READ_MS = 700;
/** The bot lands in its chat before it starts typing. */
const ARRIVE_MS = 1100;

/** More prompts than this read as a menu, not a hint. */
const MOST_CHIPS = 3;

export type PanelTab = 'activity' | 'files' | 'customize';
/** What the panel beside the chat shows: the bot itself, or its browser. */
export type PanelView = 'about' | 'browser';

export interface BotChatState {
  /** You have been through the welcome; before that, the chat waits behind it. */
  met: boolean;
  items: ChatItem[];
  typing: boolean;
  chips: string[];
  mood: BotMood;
  unread: number;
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
  instructions: string;
  /** What the bot wrote down about you and your work, oldest first. */
  memory: string[];
  /** What it runs on, as you picked it; null leaves it on the first agent that can. */
  home: BotHomeSettings | null;
  delegation: BotDelegation;
  /** Who could take work when you left the welcome: signed in, and switched on. */
  team: BotAgent[];
  panel: { open: boolean; view: PanelView; tab: PanelTab };
  dialog: 'character' | 'instructions' | null;
  /** The components on their own, for reviewing the design. */
  gallery: boolean;
}

type Settable = Omit<BotChatState, 'mood'>;

function fresh(): Settable {
  return {
    met: false,
    items: [],
    typing: false,
    chips: [],
    unread: 0,
    readAt: null,
    replyTo: null,
    look: CURATED_LOOKS[0],
    yours: [],
    name: 'Bot',
    activity: [],
    files: [],
    instructions: 'Ask before you send, merge or delete anything.',
    memory: [],
    home: null,
    delegation: { logins: [], workspaces: [], quotaShare: 90 },
    team: [],
    panel: { open: false, view: 'about', tab: 'activity' },
    dialog: null,
    gallery: false,
  };
}

let moodOverride: BotMood | null = null;

function derive(base: Settable): BotChatState {
  let mood: BotMood = 'idle';
  if (!base.met) mood = 'asleep';
  else if (moodOverride) mood = moodOverride;
  else if (base.typing) mood = 'working';
  else if (base.items.some((item) => item.kind === 'choice' && item.picked === null))
    mood = 'needs_you';
  return { ...base, mood };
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
/** You took over its browser: the bot stops after what it is doing now. */
let held = false;
/** The bot is still introducing itself: your texts answer it, unless you move on to work. */
let introducing = false;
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
      return item.title;
    case 'file':
      return item.name;
    case 'team':
      return 'Agents at work';
    case 'talk':
      return item.task;
    case 'pull-request':
      return `#${String(item.pr.number)} ${item.pr.title}`;
    case 'memory':
      return item.text;
    case 'browser':
      return item.browser.url;
    case 'before-after':
      return item.title;
  }
}

function play() {
  if (held) return;
  const beat = queue.shift();
  if (!beat) return;
  if (beat.type === 'say') {
    set({ typing: true });
    wait(typingMs(excerpt(beat.item)), () => {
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
    // You may have texted again since: only your latest text carries the receipt.
    const latest = state.items.findLast((item) => item.kind === 'text' && item.from === 'you');
    if (latest?.id === beat.itemId) set({ readAt: Date.now() });
  } else apply(beat);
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

const alreadySaid = (text: string) =>
  state.items.some((item) => item.kind === 'text' && item.from === 'you' && item.text === text);

function apply(beat: Exclude<Beat, { type: 'say' | 'pause' }>) {
  switch (beat.type) {
    case 'chips':
      // Offering what comes next is the last thing it does, the introduction included.
      introducing = false;
      set({ chips: beat.chips.filter((chip) => !alreadySaid(chip)).slice(0, MOST_CHIPS) });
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
    case 'change': {
      const latest = state.items.findLast((item) => item.kind === beat.kind);
      if (latest) changeItem(latest.id, beat.update);
      return;
    }
    case 'tapback':
      if (readItemId) set({ items: withTapback(readItemId, 'bot', beat.tapback) });
      return;
  }
}

export function changeItem(id: string, update: (item: ChatItem) => ChatItem): void {
  set({ items: state.items.map((item) => (item.id === id ? update(item) : item)) });
}

export function removeItem(id: string): void {
  set({ items: state.items.filter((item) => item.id !== id) });
}

function enqueue(beats: Step[]) {
  queue.push(...beats);
  if (timer === undefined) play();
}

export function sendBotEvent(event: ScriptEvent): void {
  // The chat has moved on, so the prompts that fitted it before no longer do.
  if (event.type !== 'new-look') set({ chips: [] });
  enqueue(respond(event));
}

type AskedItem = ItemOf<'choice'>;

/** The introduction's question you have not answered yet. */
function openQuestion(): AskedItem | undefined {
  return state.items.find(
    (item): item is AskedItem => item.kind === 'choice' && !!item.asks && item.picked === null,
  );
}

const newcomer = (): Newcomer => ({
  name: state.name,
  workspaces: state.delegation.workspaces,
  team: state.team,
  home: state.home,
});

/** Your answer closes the question, and the bot keeps what it learned from it. */
function answer({ id, asks }: AskedItem, text: string): Beat[] {
  changeItem(id, (item) => (item.kind === 'choice' ? { ...item, picked: text } : item));
  if (!asks) return [];
  const note = noteOn(asks, text, state.delegation.workspaces);
  if (note) set({ memory: [...state.memory, note] });
  return hear(asks, text, newcomer(), state.memory);
}

export function sendText(text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const asked = openQuestion();
  let beats: Beat[];
  if (introducing && isAnswer(trimmed)) {
    beats = asked ? answer(asked, trimmed) : [];
  } else {
    if (introducing) endIntroduction(trimmed);
    beats = respond({
      type: 'send',
      text: trimmed,
      // With no project to work in, nobody can start.
      team: state.delegation.workspaces.length > 0 ? state.team : [],
    });
  }
  const replyTo = state.replyTo ?? undefined;
  set({ chips: [], replyTo: null, readAt: null });
  const yours = add({ kind: 'text', from: 'you', text: trimmed, replyTo });
  reactBot(BOT_ID, { kind: 'nod' });
  enqueue([pause(READ_MS), { type: 'read', itemId: yours.id }, ...beats]);
}

/** You have work for it, so whatever it still wanted to say or ask is dropped. */
function endIntroduction(text: string) {
  const asked = openQuestion();
  if (asked) changeItem(asked.id, () => ({ ...asked, picked: text }));
  silence();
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
  reactBot(BOT_ID, { kind: 'nod' });
  const beats = answer(item, option);
  if (item.asks) enqueue([pause(READ_MS), ...beats]);
  else sendBotEvent({ type: 'pick', option });
}

export function hold(): void {
  held = true;
}

export function resume(): void {
  held = false;
  if (timer === undefined) play();
}

/** Drops the work the bot still had queued, mid-text included, but not its answer to a text it has yet to read. */
export function halt(): void {
  clearTimeout(timer);
  clearTimeout(moodTimer);
  timer = undefined;
  const unread = queue.findIndex((step) => step.type === 'read');
  queue = unread === -1 ? [] : queue.slice(unread);
  held = false;
  moodOverride = null;
  set({ typing: false });
}

/** Drops everything the bot still meant to say. */
function silence() {
  halt();
  queue = [];
  introducing = false;
}

export function startOver(): void {
  silence();
  readItemId = null;
  set(fresh());
}

export type BotWelcomeChoices = Pick<
  BotChatState,
  'name' | 'look' | 'delegation' | 'team' | 'home'
>;

/** The welcome is done: the bot goes to its chat and texts you first. */
export function meetBot(choices: BotWelcomeChoices): void {
  set({ ...choices, met: true });
  introducing = true;
  enqueue([pause(ARRIVE_MS), ...introduce(newcomer())]);
}

/** Replaces the chat with a lived-in day, for reviewing the design. */
export function loadSampleDay(): void {
  startOver();
  set({
    ...sampleDay(Date.now()),
    team: [...BOT_AGENTS],
    delegation: { ...state.delegation, workspaces: ['~/code/droidex'] },
  });
}

export function setPanel(patch: Partial<BotChatState['panel']>): void {
  set({ panel: { ...state.panel, ...patch } });
}

export function openDialog(dialog: BotChatState['dialog']): void {
  set({ dialog });
}

/** A look you built (not picked) joins "Yours", so you can come back to it. */
export function saveCharacter(look: BotLook, name: string, built = false): void {
  const newLook = !sameLook(look, state.look);
  const kept = state.yours.filter((mine) => !sameLook(mine, look));
  set({ look, name, dialog: null, yours: built ? [look, ...kept] : state.yours });
  reactBot(BOT_ID, { kind: 'hop' });
  if (newLook) sendBotEvent({ type: 'new-look' });
}

export function saveInstructions(instructions: string): void {
  set({ instructions, dialog: null });
}

export function setGallery(gallery: boolean): void {
  set({ gallery });
}

export function setMemory(memory: string[]): void {
  set({ memory });
}

export function setHome(home: BotHomeSettings): void {
  set({ home });
}

export function setDelegation(change: Partial<BotDelegation>, team: BotAgent[] = state.team): void {
  set({ delegation: { ...state.delegation, ...change }, team });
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

/** Whether you have met the bot, for the shell, which has no use for the rest. */
export function useBotMet(): boolean {
  return useSyncExternalStore(subscribe, () => state.met);
}

export function useBotChat(): BotChatState {
  return useSyncExternalStore(subscribe, botChatSnapshot);
}
