import { createHash } from 'node:crypto';
import type { BotTaskOutline } from '@droidex/protocol';
import { sentencesOf } from './taskSignals.js';
import { coverage, sameTask, termsOf } from './taskWords.js';

/** A task somebody wrote a whole brief for: the agent of a chat, or the reader from an idea of the user's. */
export interface WrittenTask {
  key: string;
  title: string;
  /** Empty while an idea waits to be written up. */
  prompt: string;
  /** What the user reads of it first, which only Bot writes. */
  outline: BotTaskOutline | null;
  /** The chat it comes from. */
  chat: string;
  ts: number;
  /** The user's own words for it, when it began as an idea of theirs. */
  said: string | null;
  saidAt: number | null;
}

/** One piece of unfinished work, as it was named at the time. */
export interface TaskSignal {
  /** Whose work it is to drop: an agent's brief takes more than one word of it. */
  author: 'user' | 'agent';
  title: string;
  /** The words that later messages are held against. */
  subject: string;
  quote: string;
  ts: number;
  /** The chat and turn that say it. */
  chat: string;
  turnId?: string;
}

/** Something said or committed after a signal that may settle it. */
export interface TaskEvidence {
  ts: number;
  text: string;
  by: 'user' | 'agent' | 'commit';
  chat?: string;
}

export interface OpenTask {
  /** The same words give the same key after the history index is rebuilt. */
  key: string;
  terms: string[];
  kind: 'deferred' | 'broken';
  title: string;
  quote: string;
  /** The brief written for it. */
  prompt?: string;
  saidBy?: TaskSignal['author'];
  /** A pull request's failing checks. */
  left: string[];
  sources: { chat: string; turnId?: string; ts: number }[];
  updatedAt: number;
  confidence: number;
}

// A turn that failed weeks ago was left for a reason.
const LOST_PER_DAY = 0.04;
const SAID_AGAIN = 0.05;
// The user went on to something else, so it is less likely to be what comes next.
const LOST_PER_CHAT_OPENED = 0.03;
const WORTH_SHOWING = 0.45;
const DAY = 24 * 60 * 60 * 1_000;

const FINISHED =
  /\b(?:done|finished|completed?|implemented|added|fixed|merged|shipped|landed|resolved|works?|working|passes|passing|in place|built|wired|removed|replaced|updated|created|sorted)\b/i;
const NOT_FINISHED =
  /\b(?:not|n't|never|without|still|yet|unfinished|remains?|remaining|deferred|postponed|left|later|next|todo|to-do|to do|will|would|should|could|if|once|blocked|failing|fails|failed)\b|n't\b/i;
const CALLED_OFF =
  /\b(?:never ?mind|nvm|forget (?:it|that|about)|don'?t bother|scrap (?:it|that|the)|no longer (?:need|want)|not needed|drop (?:it|that|the))\b/i;

interface SearchableEvidence extends TaskEvidence {
  /** Lower case, as stems are; a stem is always the start of its word. */
  searchable: string;
  /** The user drops something in it. */
  callsOff: boolean;
}

type Standing = 'open' | 'done' | 'unsure';

/**
 * The chats that broke off and were not gone on with, best first. One counts as
 * finished only on words that say so, and anything that leaves it unclear hides it.
 */
export function openTasks(
  signals: readonly TaskSignal[],
  evidence: readonly TaskEvidence[],
  now: number,
  /** When the user opened each new chat. */
  chatsOpened: readonly number[],
): OpenTask[] {
  const later = searchable(evidence);
  const tasks: OpenTask[] = [];
  for (const signal of [...signals].sort((left, right) => right.ts - left.ts)) {
    const terms = termsOf(signal.subject);
    const known = tasks.find((task) => sameTask(task.terms, terms));
    if (known) {
      addSource(known, signal);
      continue;
    }
    const task = openTask(signal, terms, later, now);
    if (task) tasks.push(task);
  }
  for (const task of tasks) {
    const passedOver = chatsOpened.filter((openedAt) => openedAt > task.updatedAt).length;
    task.confidence -= passedOver * LOST_PER_CHAT_OPENED;
  }
  return tasks
    .filter((task) => task.confidence >= WORTH_SHOWING)
    .sort((left, right) => right.confidence - left.confidence || right.updatedAt - left.updatedAt);
}

const searchable = (evidence: readonly TaskEvidence[]): SearchableEvidence[] =>
  evidence
    .map((item) => ({
      ...item,
      searchable: item.text.toLowerCase(),
      callsOff: item.by === 'user' && CALLED_OFF.test(item.text),
    }))
    .sort((left, right) => left.ts - right.ts);

/** An agent's brief is ready to start, so other new chats take nothing from it. */
const confidenceInBrief = (ts: number, now: number): number => 0.95 - ((now - ts) / DAY) * 0.01;

// An idea forgotten for two weeks is worth more than one from this morning.
const confidenceInIdea = (saidAt: number, now: number): number =>
  0.8 + Math.min((now - saidAt) / DAY, 14) * 0.01;

export const confidenceInWritten = ({ ts, saidAt }: WrittenTask, now: number): number =>
  saidAt === null ? confidenceInBrief(ts, now) : confidenceInIdea(saidAt, now);

export type KnownTask = Pick<WrittenTask, 'key' | 'title' | 'chat' | 'ts'>;

/** What a written task is called, in the form everything said later is held against. */
export const signalFor = ({ title, chat, ts }: KnownTask): TaskSignal => ({
  author: 'agent',
  title,
  // The pull request it follows up on is often merged right after.
  subject: title.replace(/#\d+/g, ''),
  quote: '',
  ts,
  chat,
});

/**
 * The written tasks that were finished or dropped since, by key. The agent that
 * wrote one also talks about it, and withdraws it itself, so its words settle nothing.
 */
export function settledTasks(
  written: readonly KnownTask[],
  evidence: readonly TaskEvidence[],
): string[] {
  const later = searchable(evidence);
  return written.flatMap((task) => {
    const signal = signalFor(task);
    const after = later.filter(
      ({ ts, chat, by }) => ts > task.ts && (chat !== task.chat || by === 'user'),
    );
    const isSettled =
      calledOff(signal, termsOf(signal.subject), after) || standingOf(signal, after) === 'done';
    return isSettled ? [task.key] : [];
  });
}

function openTask(
  signal: TaskSignal,
  terms: string[],
  later: readonly SearchableEvidence[],
  now: number,
): OpenTask | undefined {
  const after = later.filter((item) => item.ts > signal.ts);
  if (calledOff(signal, terms, after)) return undefined;
  if (after.some((item) => goesOnElsewhere(signal, item))) return undefined;
  if (standingOf(signal, after) !== 'open') return undefined;
  const { title, quote, author, chat, turnId, ts } = signal;
  return {
    key: taskKey(terms),
    terms,
    kind: 'broken',
    title,
    quote,
    saidBy: author,
    left: [],
    sources: [{ chat, turnId, ts }],
    updatedAt: ts,
    confidence: confidenceInBroken(ts, now),
  };
}

/** The user went on with a chat that broke off by naming it, or asking the same, in another. */
export const goesOnElsewhere = (
  { chat, quote }: Pick<TaskSignal, 'chat' | 'quote'>,
  item: Pick<TaskEvidence, 'by' | 'chat' | 'text'>,
): boolean =>
  item.by === 'user' &&
  item.chat !== chat &&
  (item.text.includes(chat) ||
    // "continue" is asked everywhere.
    (quote.includes(' ') && shortened(sentencesOf(item.text).at(0) ?? '') === quote));

const LONGEST_QUOTE = 200;
export const shortened = (quote: string): string =>
  quote.length > LONGEST_QUOTE ? `${quote.slice(0, LONGEST_QUOTE)}…` : quote;

export const confidenceInBroken = (updatedAt: number, now: number): number =>
  1.05 - ((now - updatedAt) / DAY) * LOST_PER_DAY;

function addSource(task: OpenTask, signal: TaskSignal): void {
  task.updatedAt = Math.max(task.updatedAt, signal.ts);
  if (task.sources.some(({ chat }) => chat === signal.chat)) return;
  task.sources.push({ chat: signal.chat, turnId: signal.turnId, ts: signal.ts });
  task.confidence += SAID_AGAIN;
}

// Whether any sentence in it can be about these terms: that takes most of its
// words, and stems are the start of theirs. It passes over most messages cheaply.
function mayMention(terms: readonly string[], searchable: string): boolean {
  let missable = Math.floor(terms.length * (1 - ABOUT_IT));
  return terms.every((term) => searchable.includes(term) || missable-- > 0);
}

/** Tells the messages that could settle one of these apart from the many that cannot. */
export function couldSettle(signals: readonly TaskSignal[]): (item: TaskEvidence) => boolean {
  const named = signals.map(({ subject }) => termsOf(subject));
  return ({ by, text }) => {
    if (by === 'user') return true;
    const searchable = text.toLowerCase();
    return named.some((terms) => mayMention(terms, searchable));
  };
}

function standingOf(signal: TaskSignal, after: readonly SearchableEvidence[]): Standing {
  const terms = termsOf(signal.subject);
  let standing: Standing = 'open';
  for (const item of after) {
    if (item.by === 'commit' && samePullRequest(signal.subject, item.text)) return 'done';
    if (!mayMention(terms, item.searchable)) continue;
    for (const sentence of clausesOf(item.text)) {
      if (coverage(terms, new Set(termsOf(sentence))) < ABOUT_IT) continue;
      if (item.by === 'commit' || saysFinished(sentence)) return 'done';
      // The user took it up again, or it came up elsewhere with no word on how it went.
      if (NOT_FINISHED.test(sentence)) standing = 'open';
      else if (item.by === 'user' || item.chat !== signal.chat) standing = 'unsure';
    }
  }
  return standing;
}

const samePullRequest = (task: string, commit: string): boolean => {
  const number = /#\d+\b/.exec(task)?.[0];
  return number !== undefined && commit.split(/(#\d+)\b/).includes(number);
};

const ABOUT_IT = 0.75;
// "The limit is in, but the dashboard still needs work" says two things.
const CLAUSES = /(?<=[.!?;])\s+|\n+|\s[-•*]\s|,?\s(?:but|while|whereas|although|though|however)\s/i;

export const clausesOf = (text: string): string[] => text.split(CLAUSES);

export const saysFinished = (clause: string): boolean =>
  FINISHED.test(clause) && !NOT_FINISHED.test(clause);

// "Never mind" answers what was just said; with a subject it can come at any time.
function calledOff(
  signal: TaskSignal,
  terms: string[],
  after: readonly SearchableEvidence[],
): boolean {
  let first = true;
  for (const item of after) {
    if (item.by !== 'user') continue;
    const next = first && item.chat === signal.chat;
    if (item.chat === signal.chat) first = false;
    if (!item.callsOff) continue;
    const said =
      item.text.split(/(?<=[.!?;])\s+/).find((sentence) => CALLED_OFF.test(sentence)) ?? '';
    const about = termsOf(said.replace(CALLED_OFF, ''));
    // A brief cannot be found again, so one word in common does not drop it.
    const isNamed =
      signal.author === 'agent'
        ? about.length > 1 && coverage(about, new Set(terms)) >= ABOUT_IT
        : coverage(about, new Set(terms)) >= 0.5;
    if (about.length === 0 ? next : isNamed) return true;
  }
  return false;
}

export const taskKey = (terms: readonly string[]): string =>
  createHash('sha256')
    .update([...terms].sort().join(' '))
    .digest('hex')
    .slice(0, 16);
