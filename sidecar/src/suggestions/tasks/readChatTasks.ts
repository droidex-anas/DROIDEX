import { open, type FileHandle } from 'node:fs/promises';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  parseSessionLineEvents,
  type StoredMessageLine,
  type StoredSessionStart,
} from '../../sessionTranscriptParser.js';
import type { IndexedMessage } from './indexedMessages.js';
import { shortened, type TaskSignal } from './reconcileTasks.js';
import { mayHoldSecret, saidTasks, sentencesOf } from './taskSignals.js';

// Reads one stored chat for work it left open. The search index says which
// messages are worth a look; their full text and the way the last turn ended
// are read from the transcript itself.

interface StoredChat {
  appSessionId: string;
  providerSessionId: string;
  path: string;
  /** Where its last indexed message ends; nothing past it is read. */
  sizeBytes: number;
  title: string;
  /** When agents' briefs were sent, whose words are not the user's own. */
  briefTimes: ReadonlySet<number>;
}

const MAY_SAY_SO =
  /\b(?:later|next|afterwards|eventually|some ?day|at some point|still|forget|remind|leave|left|skip\w*|park\w*|defer\w*|postpone\w*|blocked|to-?do|undone|follow-?ups?|not (?:yet )?(?:covered|done|built|implemented|included|wired|started|finished)|after (?:this|that)|in (?:a|another|the next) )/i;
const LONGEST_TITLE = 60;
const LINE_BYTES = 256 * 1024;
const TAIL_BYTES = 512 * 1024;

export async function readChatTasks(
  chat: StoredChat,
  messages: readonly IndexedMessage[],
): Promise<TaskSignal[]> {
  const file = await open(chat.path, 'r');
  try {
    const signals: TaskSignal[] = [];
    for (const message of messages) {
      if (message.author !== 'user' || chat.briefTimes.has(message.ts)) continue;
      if (appWrote(message) || !MAY_SAY_SO.test(message.text)) continue;
      const event = await messageAt(file, chat, message);
      if (!event?.text) continue;
      for (const { kind, subject, quote } of saidTasks(event.text))
        signals.push(signalOf(chat, event, { kind, subject, quote }));
    }
    const start = Math.max(0, chat.sizeBytes - TAIL_BYTES);
    const lines = (await read(file, start, chat.sizeBytes - start)).split('\n');
    // The first line of a tail starts midway.
    return [...signals, ...brokenOff(chat, start > 0 ? lines.slice(1) : lines)];
  } finally {
    await file.close();
  }
}

async function read(file: FileHandle, start: number, bytes: number): Promise<string> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(bytes), 0, bytes, start);
  return buffer.toString('utf8', 0, bytesRead);
}

/** The message as it was written, line breaks included. */
export async function messageAt(
  file: FileHandle,
  chat: Pick<StoredChat, 'appSessionId' | 'providerSessionId'>,
  { offset, eventIndex }: IndexedMessage,
): Promise<TranscriptEvent | undefined> {
  const line = (await read(file, offset, LINE_BYTES)).split('\n', 1)[0];
  return eventsOf(chat, line).at(eventIndex);
}

// How DROIDEX opens the prompts it writes itself: to a chat it woke, a Project's
// lead and workers, a watched pull request, a chat that tidies or imports memory.
const APP_PROMPT =
  /^\s*(?:From DROIDEX, not the user|Another DROIDEX chat |You are an independent DROIDEX thread|You lead a DROIDEX project|The agents you started have finished|Auto-fix PR |# T\d+: |You are continuing T\d+\/|Tidy the DROIDEX shared memory|Read the following local memory and instruction files|<droidex>)/i;

/** Prompts DROIDEX wrote for a chat are stored as the user's, and are not. */
export const appWrote = ({ author, text }: Pick<IndexedMessage, 'author' | 'text'>): boolean =>
  author === 'user' && APP_PROMPT.test(text);

// Turns the user ended, or that ended well. Anything else stopped the work.
const EXPECTED_ENDINGS = new Set(['completed', 'cancelled', 'permission_rejected']);

/** A chat whose last turn stopped on an error, named by the prompt that opened that turn. */
function brokenOff(chat: StoredChat, lines: readonly string[]): TaskSignal[] {
  let prompt: TranscriptEvent | undefined;
  let failed = false;
  for (const line of lines) {
    const outcome = /^\{"type":"agent_turn_outcome".*?"reason":"(\w+)"/.exec(line)?.[1];
    if (outcome && !EXPECTED_ENDINGS.has(outcome)) failed = true;
    for (const event of eventsOf(chat, line)) {
      if (event.kind === 'error') failed = true;
      else if (event.kind === 'text' && event.text) {
        failed = false;
        if (event.author === 'user') prompt = event;
      }
    }
  }
  if (!failed || !prompt?.text || mayHoldSecret(chat.title)) return [];
  if (appWrote({ author: 'user', text: prompt.text })) return [];
  const isQuotable = !chat.briefTimes.has(prompt.ts) && !mayHoldSecret(prompt.text);
  const quote = isQuotable ? (sentencesOf(prompt.text).at(0) ?? '') : '';
  const title = `Continue “${shortTitle(chat.title)}”`;
  return [signalOf(chat, prompt, { kind: 'broken', subject: chat.title, title, quote })];
}

function signalOf(
  chat: StoredChat,
  event: TranscriptEvent,
  said: Pick<TaskSignal, 'kind' | 'subject' | 'quote' | 'title'>,
): TaskSignal {
  return {
    ...said,
    quote: shortened(said.quote),
    author: 'user',
    ts: event.ts,
    chat: chat.appSessionId,
    turnId: event.id,
  };
}

// A chat nobody named is called by its first prompt, which may open with an id
// or a tag, cut short or not.
export function shortTitle(title: string): string {
  const words =
    title
      .replace(/^[\da-f-]{16,}\s+/i, '')
      .replace(/<\/?[a-z][^>]*(?:>|$)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'an untitled chat';
  return words.length > LONGEST_TITLE
    ? `${words.slice(0, LONGEST_TITLE).replace(/\s+\S*$/, '')}…`
    : words;
}

function eventsOf(
  chat: Pick<StoredChat, 'appSessionId' | 'providerSessionId'>,
  line: string,
): TranscriptEvent[] {
  if (!line) return [];
  try {
    return parseSessionLineEvents(
      chat.appSessionId,
      chat.providerSessionId,
      'primary',
      JSON.parse(line) as StoredMessageLine | StoredSessionStart,
      // What a tool returned is not read, nor any picture in it saved again.
      { canvas: null, textOnly: true },
    );
  } catch {
    return [];
  }
}
