import { open, type FileHandle } from 'node:fs/promises';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  parseSessionLineEvents,
  type StoredMessageLine,
  type StoredSessionStart,
} from '../../sessionTranscriptParser.js';
import type { IndexedMessage } from './indexedMessages.js';
import { shortened, type TaskSignal } from './reconcileTasks.js';
import { mayHoldSecret, sentencesOf } from './taskSignals.js';

// Reads one stored chat for work that broke off, and any message as it was written.

interface StoredChat {
  appSessionId: string;
  providerSessionId: string;
  path: string;
  /** Where its last indexed message ends; nothing past it is read. */
  sizeBytes: number;
  title: string;
  /** When agents' briefs were sent, whose words are not the user's own. */
  briefTimes: ReadonlySet<number>;
  /** For a last turn so long that its prompt lies before the part that is read. */
  lastPrompt: () => IndexedMessage | undefined;
}

const LONGEST_TITLE = 60;
const READ_BYTES = 256 * 1024;
const TAIL_BYTES = 512 * 1024;

/** The task a chat leaves when its last turn stopped on an error. */
export async function readChatTasks(chat: StoredChat): Promise<TaskSignal[]> {
  const file = await open(chat.path, 'r');
  try {
    const start = Math.max(0, chat.sizeBytes - TAIL_BYTES);
    const lines = (await read(file, start, chat.sizeBytes - start)).split('\n');
    // The first line of a tail starts midway.
    return brokenOff(chat, start > 0 ? lines.slice(1) : lines);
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
  // A prompt's line can hold the pictures sent with it, so it is read to its end.
  const chunks: Buffer[] = [];
  for (let position = offset; ; position += READ_BYTES) {
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(READ_BYTES),
      0,
      READ_BYTES,
      position,
    );
    const end = buffer.subarray(0, bytesRead).indexOf('\n');
    chunks.push(buffer.subarray(0, end < 0 ? bytesRead : end));
    if (end >= 0 || bytesRead < READ_BYTES) break;
  }
  return eventsOf(chat, Buffer.concat(chunks).toString('utf8')).at(eventIndex);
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
  let inTail: TranscriptEvent | undefined;
  let failed = false;
  for (const line of lines) {
    const outcome = /^\{"type":"agent_turn_outcome".*?"reason":"(\w+)"/.exec(line)?.[1];
    if (outcome && !EXPECTED_ENDINGS.has(outcome)) failed = true;
    for (const event of eventsOf(chat, line)) {
      if (event.kind === 'error') failed = true;
      else if (event.kind === 'text' && event.text) {
        failed = false;
        if (event.author === 'user') inTail = event;
      }
    }
  }
  if (!failed || mayHoldSecret(chat.title)) return [];
  const prompt = inTail ?? chat.lastPrompt();
  if (!prompt?.text) return [];
  if (appWrote({ author: 'user', text: prompt.text })) return [];
  const isQuotable = !chat.briefTimes.has(prompt.ts) && !mayHoldSecret(prompt.text);
  const quote = isQuotable ? (sentencesOf(prompt.text).at(0) ?? '') : '';
  const title = `Continue “${shortTitle(chat.title)}”`;
  return [
    {
      author: 'user',
      subject: chat.title,
      title,
      quote: shortened(quote),
      ts: prompt.ts,
      chat: chat.appSessionId,
      turnId: inTail?.id,
    },
  ];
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
