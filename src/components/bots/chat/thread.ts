// What the chat shows, worked out from what Bot's backend holds.

import type {
  BotActivityRow,
  BotDecisionView,
  BotHomeMessage,
  BotHomeSettings,
  Teammate,
} from '@droidex/protocol';
import {
  extractLibraryArtifactTags,
  libraryArtifactTag,
  type ParsedLibraryArtifactRef,
} from '../../../features/library/libraryArtifactTags';
import { composePrompt } from '../../../lib/composePrompt';
import { isImagePath } from '../../../lib/localImage';
import { markdownToPlainText } from '../../../lib/markdownText';
import { splitPastedTexts, withPastedTexts } from '../../../lib/pastedText';
import { userMessageAttachments } from '../../../lib/promptMentions';
import { loginKey } from '../accounts';
import { isOpen, type Doing } from './doing';
import type { Said } from './draft';

type MessageOf<K extends BotHomeMessage['kind']> = Extract<BotHomeMessage, { kind: K }>;
export type YourMessage = MessageOf<'user'>;
export type BotsMessage = MessageOf<'bot'>;
export type TeammatesMessage = MessageOf<'teammate'>;
/** The card on which the bot offers a teammate. */
export type OfferMessage = MessageOf<'proposal'>;
/** Said by nobody: a notice, a move to another model, a text you took back. */
export type AsideMessage = MessageOf<'notice' | 'divider' | 'user'>;

export type ThreadEntry =
  | { kind: 'yours'; id: string; at: number; message: YourMessage }
  | { kind: 'bots'; id: string; at: number; message: BotsMessage }
  | { kind: 'teammate'; id: string; at: number; message: TeammatesMessage }
  /** A teammate at work on a message from this chat. */
  | { kind: 'at-work'; id: string; at: null; teammate: Teammate }
  /** `asked` once you have written to the teammate it offers. */
  | { kind: 'offer'; id: string; at: number; message: OfferMessage; asked: boolean }
  | { kind: 'aside'; id: string; at: number; message: AsideMessage }
  | { kind: 'job'; id: string; at: number; job: BotActivityRow }
  | { kind: 'decision'; id: string; at: number; decision: BotDecisionView }
  /** The page it went to, for as long as it is open. */
  | { kind: 'page'; id: string; at: number; chat: string }
  /** The app on your Mac it worked in last. */
  | { kind: 'app'; id: string; at: number }
  | { kind: 'doing'; id: 'doing'; at: null; doing: Doing };

function messageEntry(message: BotHomeMessage, messages: readonly BotHomeMessage[]): ThreadEntry {
  const { id, at } = message;
  if (message.kind === 'bot') return { kind: 'bots', id, at, message };
  if (message.kind === 'teammate') return { kind: 'teammate', id, at, message };
  if (message.kind === 'proposal') {
    const { id: teammate } = message.teammate;
    const asked = messages.some((one) => one.kind === 'user' && one.to?.includes(teammate));
    return { kind: 'offer', id, at, message, asked };
  }
  if (message.kind === 'user' && message.delivery !== 'cancelled')
    return { kind: 'yours', id, at, message };
  return { kind: 'aside', id, at, message };
}

/** A question of the bot's that still takes an answer. */
export const takesAnswer = ({ subject, awaitsUser, settlement }: BotDecisionView) =>
  subject.kind === 'user-choice' && awaitsUser && !settlement;

const modelKey = ({ login, modelId }: BotHomeSettings) => `${loginKey(login)} ${modelId}`;

export function threadEntries({
  messages,
  jobs,
  decisions,
  settled,
  page,
  app,
  atWork,
  doing,
}: {
  messages: readonly BotHomeMessage[];
  jobs: readonly BotActivityRow[];
  /** Everything that waits on you. */
  decisions: readonly BotDecisionView[];
  /** What you answered while this window was open; it stands in for the same one above. */
  settled: readonly BotDecisionView[];
  /** The chat whose page is open, and since when the bot has been at it. */
  page: { chat: string; since: number } | null;
  /** Since when the bot has been in an app. */
  app: number | null;
  atWork: readonly Teammate[];
  doing: Doing | null;
}): ThreadEntry[] {
  const entries: ThreadEntry[] = [];
  let runsOn: string | undefined;
  for (const message of messages) {
    if (message.kind === 'divider') {
      // A new name or personality starts a new chat too; only a move is news.
      const { settings, previous } = message;
      // The one before it may be on a page that is not loaded.
      const before = previous ? modelKey(previous) : runsOn;
      runsOn = modelKey(settings);
      if (before === undefined || before === runsOn) continue;
    }
    entries.push(messageEntry(message, messages));
    for (const job of jobs)
      if (job.sourceMessageId === message.id)
        entries.push({ kind: 'job', id: job.commitmentId, at: message.at, job });
  }
  const place = (entry: ThreadEntry & { at: number }) => {
    const next = entries.findIndex(({ at }) => at !== null && at > entry.at);
    entries.splice(next === -1 ? entries.length : next, 0, entry);
  };
  if (page)
    place({ kind: 'page', id: `page:${String(page.since)}`, at: page.since, chat: page.chat });
  if (app !== null) place({ kind: 'app', id: `app:${String(app)}`, at: app });
  const waiting = decisions.filter(({ id }) => !settled.some((answered) => answered.id === id));
  for (const decision of [...waiting.filter((one) => !isOpen(one)), ...settled]) {
    const at = decision.settlement?.at ?? decision.createdAt;
    place({ kind: 'decision', id: decision.id, at, decision });
  }
  for (const decision of waiting.filter(isOpen))
    entries.push({ kind: 'decision', id: decision.id, at: decision.createdAt, decision });
  if (doing) entries.push({ kind: 'doing', id: 'doing', at: null, doing });
  for (const teammate of atWork)
    entries.push({ kind: 'at-work', id: `at-work:${teammate.id}`, at: null, teammate });
  return entries;
}

/**
 * Your texts that say how far they got, as in Messages: the latest while it
 * waits, and the last one the bot has read until it texts back. A teammate's
 * face says it for what you wrote to that.
 */
export function withReceipt(entries: readonly ThreadEntry[]): string[] {
  const yours = entries
    .filter((entry) => entry.kind === 'yours')
    .filter(({ message }) => message.to === undefined);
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
  const { text, pasted, files, library } = readMessage(message);
  // A job's timeline keeps only the start of a long message, which may end inside a tag.
  const words = text.replace(/\s*<(?:library-artifact |pasted-content)[^]*$/, '');
  if (words) return words;
  if (pasted.length > 0 || text.startsWith('<pasted-content')) return 'Pasted text';
  if (files.length + library.length > 1) return `${String(files.length + library.length)} files`;
  if (library.length > 0) return library[0].title;
  return files.some(isImagePath) ? 'Photo' : 'File';
}

/**
 * Home's messages are text alone: a reply quotes what it answers first, and
 * what comes along goes last: what you pasted, library items as tags and then
 * files by path.
 */
export function writeMessage({ text, pasted, files, library }: Said, quoted?: string): string {
  const words = [withPastedTexts(text, pasted), ...library.map(libraryArtifactTag)]
    .filter(Boolean)
    .join('\n\n');
  const said = composePrompt(words, [], [...files]);
  return quoted === undefined ? said : `> ${excerpt(quoted)}\n\n${said}`;
}

const QUOTED = /^> (.+)\n\n([\s\S]+)$/;
/** How Home words what you said about one job. */
const ABOUT_A_JOB = /^About "(.+?)" \(c_[\w-]+\): ([\s\S]+)$/;

export function readMessage(message: string): {
  quote: string | null;
  text: string;
  pasted: string[];
  files: string[];
  library: ParsedLibraryArtifactRef[];
} {
  const [, quote, said] = QUOTED.exec(message) ?? ABOUT_A_JOB.exec(message) ?? [];
  const quoted = quote && said;
  const { text: words, pastedTexts } = splitPastedTexts(quoted ? said : message);
  const { text, files } = userMessageAttachments(words, undefined);
  const { artifacts, cleanText } = extractLibraryArtifactTags(text);
  return {
    quote: quoted ? markdownToPlainText(quote) : null,
    text: cleanText,
    pasted: pastedTexts.map((paste) => paste.text),
    files,
    library: artifacts,
  };
}
