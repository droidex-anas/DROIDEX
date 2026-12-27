import { randomUUID } from 'node:crypto';
import {
  BOT_QUIET_REPLY,
  type BotHomeMessage,
  type BotHomeSettings,
  type BotReceiptState,
  type TranscriptEvent,
  type UsageLimit,
} from '@droidex/protocol';
import type { UserWords } from '../sidebar/botMessage.js';
import type { BotRecord } from './botStore.js';
import { tellHome, withdrawNotice } from './commitments.js';
import { localTime } from './reminders.js';

// The Home conversation as the user reads it, across every segment. It is kept
// in the record rather than read back from transcripts: one Home turn joins
// several messages and DROIDEX's own notes, and each message changes in the
// same commit as the delivery it shows.

/** The newest messages the record keeps. Older ones stay only in the segments' transcripts. */
const KEPT_MESSAGES = 1_000;
const PAGE_MESSAGES = 50;
/** How much of a message Home is reminded of when the user reacts to it. */
const QUOTED_CHARS = 200;

/** The brief of the suggested task this message hands over. An agent may have written it. */
export function briefOf(
  { handedTasks }: Pick<BotRecord, 'handedTasks'>,
  messageId: string,
): string | undefined {
  return handedTasks.find((task) => task.messageId === messageId)?.brief;
}

export function addHomeMessage(draft: BotRecord, message: BotHomeMessage): void {
  draft.conversation = [...draft.conversation, message].slice(-KEPT_MESSAGES);
  if (draft.handedTasks.length === 0) return;
  const kept = new Set(draft.conversation.map(({ id }) => id));
  draft.handedTasks = draft.handedTasks.filter(({ messageId }) => kept.has(messageId));
}

/** Why a Home turn failed, shown once while the same thing keeps happening. */
export function addFailureNotice(
  draft: BotRecord,
  failure: { segment: string; text: string; limit?: UsageLimit },
  at: number,
): void {
  const last = draft.conversation.at(-1);
  const isRepeat = last?.kind === 'notice' && last.text === failure.text;
  const id = isRepeat ? last.id : randomUUID();
  if (isRepeat) draft.conversation.pop();
  addHomeMessage(draft, { kind: 'notice', id, at, ...failure });
}

export function markDelivery(
  draft: BotRecord,
  messageIds: ReadonlySet<string>,
  delivery: BotReceiptState,
): void {
  for (const message of draft.conversation) {
    if (message.kind !== 'user' || !messageIds.has(message.id)) continue;
    message.delivery = delivery;
    if (delivery === 'delivered') message.readAt = Date.now();
  }
}

/**
 * What a message of the user's opens with that is Bot's: the start of the one
 * they reply to, or the title of the job they write about (BotService.steerCommitment).
 */
const BOTS_OWN = /^(?:> (.+)\n\n|About "([^]+)" \(c_[\w-]+\): )/;
/** What it carries after their words: pasted text, which may be anyone's, and Library items. */
const CARRIED =
  /(?:^|\n\n)<(?:(?:pasted-content|quoted-text)(?:-\d+)?>\n|library-artifact id=)[^]*$/;
/** Enough of the end of what Bot wrote to show what a bare yes answers. */
const ANSWERED_CHARS = 600;
const LONGEST_QUOTE = 4_000;
const IN_A_ROW_MS = 60 * 60_000;

/** Its words alone, so that neither case nor how a quote mark was typed matters. */
const wordsIn = (text: string): string =>
  ` ${(text.toLowerCase().match(/[^\s\p{P}]+/gu) ?? []).join(' ')} `;

/** What the user wrote or chose, each with what it answers. */
function* saidByUser({ conversation, decisions, handedTasks }: UserSays) {
  // An agent may have written what a suggested task says.
  const tasks = new Set(handedTasks.map(({ messageId }) => messageId));
  let before: string | undefined;
  for (const message of conversation) {
    if (message.kind === 'bot') before = message.text.slice(-ANSWERED_CHARS);
    if (message.kind !== 'user' || message.delivery === 'cancelled' || tasks.has(message.id))
      continue;
    const [opening = '', reply, job] = BOTS_OWN.exec(message.text) ?? [];
    let context = before && `after Bot wrote ${JSON.stringify(before)}`;
    if (reply) context = `in reply to ${JSON.stringify(reply)}`;
    if (job) context = `about the job ${JSON.stringify(job)}`;
    const text = message.text.slice(opening.length).replace(CARRIED, '');
    yield { text, context, at: message.at };
  }
  for (const { subject, settlement } of decisions) {
    if (subject.kind !== 'user-choice' || !settlement) continue;
    const { choice, at } = settlement;
    const context = `as their answer to Bot's question ${JSON.stringify(subject.question.slice(-ANSWERED_CHARS))}`;
    if (choice.kind === 'answer') yield { text: choice.text, context, at };
    if (choice.kind === 'option') yield { text: choice.option, context, at };
  }
}

type UserSays = Pick<BotRecord, 'conversation' | 'decisions' | 'handedTasks'>;

/**
 * The newest thing the user told Bot that holds `words`, whole, so that a later
 * "not yet" is what counts. A yes they gave to several questions in a row comes
 * once for each, oldest first. Throws when there is none.
 */
export function userWords(bot: UserSays, words: string): UserWords[] {
  const wanted = wordsIn(words);
  const all = [...saidByUser(bot)].sort((a, b) => a.at - b.at);
  const last = all.findLastIndex(({ text }) => wordsIn(text).includes(wanted));
  if (last < 0 || !wanted.trim())
    throw new Error(
      'The user wrote you no such words. Copy them exactly from their message, without what they pasted or a task they picked, or leave userSaid out.',
    );
  const newest = all[last];
  const isRepeat = ({ text, at }: typeof newest) =>
    newest.at - at < IN_A_ROW_MS && wordsIn(text) === wordsIn(newest.text);
  let first = last;
  while (last - first < 2 && first > 0 && isRepeat(all[first - 1])) first -= 1;
  const said = all.slice(first, last + 1);
  if (said.reduce((length, { text }) => length + text.length, 0) > LONGEST_QUOTE)
    throw new Error('That message is too long to pass on. Ask the user to say it in a short one.');
  return said.map((one) => ({ ...one, at: localTime(one.at) }));
}

/** Bot's reaction to a message the user sent, in place of any earlier one. */
export function reactToUser(draft: BotRecord, messageId: string, reaction: string): void {
  const message = draft.conversation.find(({ id }) => id === messageId);
  if (message?.kind === 'user') message.reaction = reaction;
}

/**
 * The user's reaction to a message Bot wrote; null takes it back. Home hears
 * it, as it would hear a word. False when Bot wrote no such message.
 */
export function reactToBot(
  draft: BotRecord,
  messageId: string,
  reaction: string | null,
  now: number,
): boolean {
  const message = draft.conversation.find(({ id }) => id === messageId);
  if (message?.kind !== 'bot') return false;
  if (message.reaction === (reaction ?? undefined)) return true;
  if (reaction === null) {
    delete message.reaction;
    withdrawNotice(draft, messageId);
    return true;
  }
  message.reaction = reaction;
  const said =
    message.text.length > QUOTED_CHARS ? `${message.text.slice(0, QUOTED_CHARS)}…` : message.text;
  const text = `The user reacted ${reaction} to your message "${said}". Take it as you would in a chat. It answers no ask_user question and is no consent to merge, deploy or publish.`;
  tellHome(draft, messageId, text, now);
  return true;
}

/**
 * Marks where Home's active segment or model begins, after `previous`. One
 * nobody wrote under gives its divider to the next.
 */
export function addDivider(draft: BotRecord, segment: string, previous?: BotHomeSettings): void {
  const { settings } = draft.home;
  if (!settings) return;
  const last = draft.conversation.at(-1);
  const divider = { kind: 'divider' as const, at: Date.now(), segment, settings };
  if (last?.kind === 'divider') draft.conversation.splice(-1, 1, { ...last, ...divider });
  else addHomeMessage(draft, { ...divider, id: randomUUID(), ...(previous && { previous }) });
}

/** One page, oldest first, ending just before `before`. Undefined when that message is not kept. */
export function homePage(
  { conversation }: Pick<BotRecord, 'conversation'>,
  before?: string,
): { messages: BotHomeMessage[]; nextCursor?: string } | undefined {
  const end =
    before === undefined ? conversation.length : conversation.findIndex(({ id }) => id === before);
  if (end === -1) return undefined;
  const start = Math.max(0, end - PAGE_MESSAGES);
  const messages = conversation.slice(start, end);
  const oldest = messages.at(0);
  return { messages, ...(start > 0 && oldest && { nextCursor: oldest.id }) };
}

/** Joins Home's streamed text into whole messages. A tool call or the turn's end completes one. */
export class HomeReply {
  private text = '';
  private messageId?: string;

  /** Returns the message this row completed, if any. */
  add(row: TranscriptEvent): string | undefined {
    if (row.author === 'user') return undefined;
    if (row.kind === 'tool_call') return this.finish();
    if (row.kind !== 'text') return undefined;
    // Droid deltas can lack an id, and then belong to one uninterrupted message.
    const messageId = row.textUpdate?.messageId ?? '';
    const completed = messageId === this.messageId ? undefined : this.finish();
    this.text = (row.textUpdate?.kind === 'snapshot' ? '' : this.text) + (row.text ?? '');
    this.messageId = messageId;
    return completed;
  }

  finish(): string | undefined {
    const said = this.text.trim();
    const text = said.endsWith(BOT_QUIET_REPLY)
      ? said.slice(0, -BOT_QUIET_REPLY.length).trim()
      : said;
    this.text = '';
    this.messageId = undefined;
    return text || undefined;
  }
}
