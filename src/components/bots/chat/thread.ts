// What the chat shows, worked out from what Bot's backend holds.

import {
  BOT_QUIET_REPLY,
  type BotActivityRow,
  type BotDecisionView,
  type BotHomeMessage,
  type TranscriptEvent,
} from '@droidex/protocol';
import type { BotClientState } from '../../../features/bot/client';
import {
  extractLibraryArtifactTags,
  libraryArtifactTag,
  type ParsedLibraryArtifactRef,
} from '../../../features/library/libraryArtifactTags';
import { composePrompt } from '../../../lib/composePrompt';
import { isImagePath } from '../../../lib/localImage';
import { markdownToPlainText } from '../../../lib/markdownText';
import { userMessageAttachments } from '../../../lib/promptMentions';
import { browserToolOf } from '../../../lib/browserTools';
import { toolMeta, type ToolCat } from '../../../lib/tools';
import { loginKey } from '../accounts';
import type { Said } from './draft';

type MessageOf<K extends BotHomeMessage['kind']> = Extract<BotHomeMessage, { kind: K }>;
export type YourMessage = MessageOf<'user'>;
export type BotsMessage = MessageOf<'bot'>;
/** Said by nobody: a notice, a move to another model, a text you took back. */
export type AsideMessage = MessageOf<'notice' | 'divider' | 'user'>;

/** What the bot is up to this moment, shown where its next text will come. */
export type Doing = 'thinking' | 'searching' | 'working' | 'typing';

export type ThreadEntry =
  | { kind: 'yours'; id: string; at: number; message: YourMessage }
  | { kind: 'bots'; id: string; at: number; message: BotsMessage }
  | { kind: 'aside'; id: string; at: number; message: AsideMessage }
  | { kind: 'job'; id: string; at: number; job: BotActivityRow }
  | { kind: 'decision'; id: string; at: number; decision: BotDecisionView }
  /** Its browser, live, while it works on a page. */
  | { kind: 'page'; id: 'page'; at: null; chat: string }
  | { kind: 'doing'; id: 'doing'; at: null; doing: Doing };

function messageEntry(message: BotHomeMessage): ThreadEntry {
  const { id, at } = message;
  if (message.kind === 'bot') return { kind: 'bots', id, at, message };
  if (message.kind === 'user' && message.delivery !== 'cancelled')
    return { kind: 'yours', id, at, message };
  return { kind: 'aside', id, at, message };
}

/** A question of the bot's that still takes an answer. */
export const takesAnswer = ({ subject, awaitsUser, settlement }: BotDecisionView) =>
  subject.kind === 'user-choice' && awaitsUser && !settlement;

/** Waits on you now, rather than for whenever you get to it. */
export const isOpen = (decision: BotDecisionView) =>
  decision.awaitsUser && decision.state !== 'deferred';

export function threadEntries({
  messages,
  jobs,
  decisions,
  settled,
  page,
  doing,
}: {
  messages: readonly BotHomeMessage[];
  jobs: readonly BotActivityRow[];
  /** Everything that waits on you. */
  decisions: readonly BotDecisionView[];
  /** What you answered while this window was open; it stands in for the same one above. */
  settled: readonly BotDecisionView[];
  /** The chat whose page it works on right now. */
  page: string | null;
  doing: Doing | null;
}): ThreadEntry[] {
  const entries: ThreadEntry[] = [];
  let runsOn: string | undefined;
  for (const message of messages) {
    if (message.kind === 'divider') {
      // A new name or personality starts a new chat too; only a move is news.
      const { login, modelId } = message.settings;
      const before = runsOn;
      runsOn = `${loginKey(login)} ${modelId}`;
      if (before === undefined || before === runsOn) continue;
    }
    entries.push(messageEntry(message));
    for (const job of jobs)
      if (job.sourceMessageId === message.id)
        entries.push({ kind: 'job', id: job.commitmentId, at: message.at, job });
  }
  const waiting = decisions.filter(({ id }) => !settled.some((answered) => answered.id === id));
  for (const decision of [...waiting.filter((one) => !isOpen(one)), ...settled]) {
    const at = decision.settlement?.at ?? decision.createdAt;
    const next = entries.findIndex((entry) => entry.at !== null && entry.at > at);
    const entry: ThreadEntry = { kind: 'decision', id: decision.id, at, decision };
    entries.splice(next === -1 ? entries.length : next, 0, entry);
  }
  for (const decision of waiting.filter(isOpen))
    entries.push({ kind: 'decision', id: decision.id, at: decision.createdAt, decision });
  if (page) entries.push({ kind: 'page', id: 'page', at: null, chat: page });
  if (doing) entries.push({ kind: 'doing', id: 'doing', at: null, doing });
  return entries;
}

/**
 * Your texts that say how far they got, as in Messages: the latest while it
 * waits, and the last one the bot has read until it texts back.
 */
export function withReceipt(entries: readonly ThreadEntry[]): string[] {
  const yours = entries.filter((entry) => entry.kind === 'yours');
  const latest = yours.at(-1);
  const read = yours.findLast(({ message }) => message.delivery === 'delivered');
  const receipts: string[] = [];
  if (read) {
    const since = read.message.readAt ?? read.at;
    if (!entries.some(({ kind, at }) => kind === 'bots' && at > since)) receipts.push(read.id);
  }
  if (latest?.message.delivery === 'queued') receipts.push(latest.id);
  return receipts;
}

/** Whether a live row is words for you, and not the start of the reply that says nothing. */
function isForYou(row: TranscriptEvent): boolean {
  const text = row.kind === 'text' && row.author !== 'user' ? (row.text ?? '').trim() : '';
  return text !== '' && !BOT_QUIET_REPLY.startsWith(text) && !text.startsWith(BOT_QUIET_REPLY);
}

const LOOKS_UP = new Set<ToolCat>(['read', 'search', 'web']);

/** A step of its own that needs your yes stops it until you answer, after "Later" too. A question does not. */
export const holdsTurn = ({ subject, commitmentId }: BotDecisionView) =>
  subject.kind === 'native-permission' && !commitmentId;

/** Steps can follow each other in a blink, so what shows it at one changes only for a step that lasts. */
export const STEADY_MS = 800;

/**
 * What it is at in the turn under way. A step shows until the next one, so what
 * happens between two of them never does.
 */
export function doingOf({
  snapshot,
  homeLive,
}: Pick<BotClientState, 'snapshot' | 'homeLive'>): Doing | null {
  if (!snapshot?.home.busy) return null;
  const row = homeLive.findLast((one) => one.kind === 'tool_call' || isForYou(one));
  if (row && row.kind !== 'tool_call') return 'typing';
  if (snapshot.decisions.some(holdsTurn)) return null;
  // It thinks over what you said. After words of its own the turn may just be ending.
  if (!row) return snapshot.home.answering ? 'thinking' : null;
  const { cat } = toolMeta(row.toolName, row.toolArgs);
  return LOOKS_UP.has(cat) || browserToolOf(row.toolName) ? 'searching' : 'working';
}

const EXCERPT_CHARS = 140;

/** The start of a message in one line. It reaches the bot too, so only links are shortened: a `*` may be meant. */
export function excerpt(message: string): string {
  const line = wordsOf(message)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > EXCERPT_CHARS ? `${line.slice(0, EXCERPT_CHARS - 1)}…` : line;
}

/** What a message says; one without words says what it brought. */
export function wordsOf(message: string): string {
  const { text, files, library } = readMessage(message);
  // A job's timeline keeps only the start of a long message, which may end inside a tag.
  const words = text.replace(/\s*<library-artifact [^]*$/, '');
  if (words) return words;
  if (files.length + library.length > 1) return `${String(files.length + library.length)} files`;
  if (library.length > 0) return library[0].title;
  return files.some(isImagePath) ? 'Photo' : 'File';
}

/**
 * Home's messages are text alone: a reply quotes what it answers first, and
 * what comes along goes last, library items as tags and then files by path.
 */
export function writeMessage({ text, files, library }: Said, quoted?: string): string {
  const words = [text, ...library.map(libraryArtifactTag)].filter(Boolean).join('\n\n');
  const said = composePrompt(words, [], [...files]);
  return quoted === undefined ? said : `> ${excerpt(quoted)}\n\n${said}`;
}

const QUOTED = /^> (.+)\n\n([\s\S]+)$/;
/** How Home words what you said about one job. */
const ABOUT_A_JOB = /^About "(.+?)" \(c_[\w-]+\): ([\s\S]+)$/;

export function readMessage(message: string): {
  quote: string | null;
  text: string;
  files: string[];
  library: ParsedLibraryArtifactRef[];
} {
  const [, quote, said] = QUOTED.exec(message) ?? ABOUT_A_JOB.exec(message) ?? [];
  const quoted = quote && said;
  const { text, files } = userMessageAttachments(quoted ? said : message, undefined);
  const { artifacts, cleanText } = extractLibraryArtifactTags(text);
  return {
    quote: quoted ? markdownToPlainText(quote) : null,
    text: cleanText,
    files,
    library: artifacts,
  };
}
