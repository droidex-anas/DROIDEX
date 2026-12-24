import { createHash } from 'node:crypto';
import type { SuggestedTaskKind } from '@droidex/protocol';
import { sentencesOf } from './taskSignals.js';
import {
  coverage,
  partsOf,
  sameTask,
  startsWithVerb,
  termsOf,
  type TaskPart,
} from './taskWords.js';

/** Older laptops also send plans and promises, which this one no longer reads. */
export type OpenKind = Exclude<SuggestedTaskKind, 'plan' | 'promise'>;

/** A task an agent wrote a whole brief for. */
export interface WrittenTask {
  key: string;
  title: string;
  prompt: string;
  /** The chat that wrote it. */
  chat: string;
  ts: number;
}

/** One place that says some work is unfinished. */
export interface TaskSignal {
  kind: OpenKind;
  author: 'user' | 'agent';
  /** Set when the subject is a chat or pull request's own name rather than words for the work. */
  title?: string;
  subject: string;
  quote: string;
  ts: number;
  /** The chat and turn that say it; a pull request's checks have no turn. */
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
  kind: OpenKind;
  title: string;
  quote: string;
  /** The brief an agent wrote for it. */
  prompt?: string;
  saidBy?: TaskSignal['author'];
  done: string[];
  left: string[];
  sources: { chat: string; turnId?: string; ts: number }[];
  updatedAt: number;
  confidence: number;
}

const CONFIDENCE: Record<OpenKind, number> = {
  broken: 0.85,
  deferred: 0.65,
  blocker: 0.6,
};
const USER_SAID_IT = 0.2;
const SAID_AGAIN = 0.05;
// A turn that failed weeks ago was left for a reason; put-off work stays put off.
const LOST_PER_DAY: Record<OpenKind, number> = {
  broken: 0.04,
  deferred: 0.01,
  blocker: 0.01,
};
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

type Standing = { state: 'open' } | { state: 'done'; by: TaskEvidence } | { state: 'unsure' };

/**
 * What is still open, best first. A piece counts as finished only on words that
 * say so, and anything that leaves it unclear hides the task.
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

/** How long agent briefs count: one is ready to start, so other new chats take nothing from it. */
export const confidenceInBrief = (ts: number, now: number): number =>
  0.95 - ((now - ts) / DAY) * 0.01;

/** What a written task is called, in the form everything said later is held against. */
export const signalFor = ({ title, chat, ts }: Omit<WrittenTask, 'prompt'>): TaskSignal => ({
  kind: 'deferred',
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
  written: readonly Omit<WrittenTask, 'prompt'>[],
  evidence: readonly TaskEvidence[],
): string[] {
  const later = searchable(evidence);
  return written.flatMap((task) => {
    const signal = signalFor(task);
    const after = later.filter(
      ({ ts, chat, by }) => ts > task.ts && (chat !== task.chat || by === 'user'),
    );
    const [part] = partsNamedBy(signal);
    const isSettled =
      calledOff(signal, part.terms, after) || standingOf(part, signal, after).state === 'done';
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
  if (signal.kind === 'broken' && after.some((item) => goesOnElsewhere(signal, item)))
    return undefined;
  const parts = partsNamedBy(signal);
  const standings = parts.map((part) => standingOf(part, signal, after));
  if (standings.some(({ state }) => state === 'unsure')) return undefined;
  const left = parts.filter((_, index) => standings[index].state === 'open');
  if (left.length === 0) return undefined;
  const finished = standings.flatMap((standing) =>
    standing.state === 'done' ? [standing.by] : [],
  );
  const sources = [{ chat: signal.chat, turnId: signal.turnId, ts: signal.ts }];
  for (const { chat, ts } of finished)
    if (chat && !sources.some((source) => source.chat === chat))
      sources.push({ chat, turnId: undefined, ts });
  const updatedAt = Math.max(signal.ts, ...finished.map(({ ts }) => ts));
  return {
    key: taskKey(terms),
    terms,
    kind: signal.kind,
    title: signal.title ?? titleOf(signal.subject, parts, left),
    quote: signal.quote,
    saidBy: signal.author,
    done: parts.filter((part) => !left.includes(part)).map(({ text }) => text),
    left: left.map(({ text }) => text),
    sources,
    updatedAt,
    confidence: confidenceIn(signal.kind, signal.author, updatedAt, now),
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

export const confidenceIn = (
  kind: OpenKind,
  author: TaskSignal['author'],
  updatedAt: number,
  now: number,
): number =>
  CONFIDENCE[kind] +
  (author === 'user' ? USER_SAID_IT : 0) -
  ((now - updatedAt) / DAY) * LOST_PER_DAY[kind];

function addSource(task: OpenTask, signal: TaskSignal): void {
  task.updatedAt = Math.max(task.updatedAt, signal.ts);
  if (task.sources.some(({ chat }) => chat === signal.chat)) return;
  task.sources.push({ chat: signal.chat, turnId: signal.turnId, ts: signal.ts });
  task.confidence += SAID_AGAIN;
}

const partsNamedBy = (signal: TaskSignal): TaskPart[] =>
  signal.title
    ? [{ text: signal.subject, terms: termsOf(signal.subject) }]
    : partsOf(signal.subject);

// Whether any sentence in it can be about this piece: that takes most of its
// words, and stems are the start of theirs. It passes over most messages cheaply.
function mayMention({ terms }: TaskPart, searchable: string): boolean {
  let missable = Math.floor(terms.length * (1 - ABOUT_IT));
  return terms.every((term) => searchable.includes(term) || missable-- > 0);
}

/** Tells the messages that could settle one of these apart from the many that cannot. */
export function couldSettle(signals: readonly TaskSignal[]): (item: TaskEvidence) => boolean {
  const parts = signals.flatMap(partsNamedBy);
  return ({ by, text }) => {
    if (by === 'user') return true;
    const searchable = text.toLowerCase();
    return parts.some((part) => mayMention(part, searchable));
  };
}

function standingOf(
  part: TaskPart,
  signal: TaskSignal,
  after: readonly SearchableEvidence[],
): Standing {
  let standing: Standing = { state: 'open' };
  for (const item of after) {
    if (item.by === 'commit' && samePullRequest(part.text, item.text))
      return { state: 'done', by: item };
    if (!mayMention(part, item.searchable)) continue;
    for (const sentence of clausesOf(item.text)) {
      if (coverage(part.terms, new Set(termsOf(sentence))) < ABOUT_IT) continue;
      if (item.by === 'commit' || saysFinished(sentence)) return { state: 'done', by: item };
      // The user took it up again, or it came up elsewhere with no word on how it went.
      if (NOT_FINISHED.test(sentence)) standing = { state: 'open' };
      else if (item.by === 'user' || item.chat !== signal.chat) standing = { state: 'unsure' };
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

// A piece of work is named as it was. "Finish" is for one that is partly done.
function titleOf(subject: string, parts: readonly TaskPart[], left: readonly TaskPart[]): string {
  if (left.length === parts.length) return capitalised(subject);
  const words = left.map(({ text }) => text).join(' and ');
  if (startsWithVerb(words)) return capitalised(words);
  // "Pairing" opens a sentence in the quote and sits inside one here; names keep their capital.
  const opener = /^[A-Z][a-z]+(?= )/.exec(words)?.[0];
  return `Finish ${opener && !NAMES.test(opener) ? opener.toLowerCase() + words.slice(opener.length) : words}`;
}

const NAMES =
  /^(?:Android|Apple|Chrome|Claude|Codex|Devin|Droid|Droidex|Electron|Figma|Google|Linear|Linux|Mac|Notion|Python|React|Safari|Slack|Swift|Windows)$/;

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export const taskKey = (terms: readonly string[]): string =>
  createHash('sha256')
    .update([...terms].sort().join(' '))
    .digest('hex')
    .slice(0, 16);
