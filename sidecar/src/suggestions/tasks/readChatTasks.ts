import { open, type FileHandle } from 'node:fs/promises';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  parseSessionLineEvents,
  type StoredMessageLine,
  type StoredSessionStart,
} from '../../sessionTranscriptParser.js';
import { withTodoSnapshot } from '../../todoSnapshot.js';
import type { IndexedMessage } from './indexedMessages.js';
import type { TaskSignal } from './reconcileTasks.js';
import { mayHoldSecret, saidTasks, sentencesOf } from './taskSignals.js';
import { startsWithVerb } from './taskWords.js';

// Reads one stored chat for work it left open. The search index says which
// messages are worth a look; their full text, the last plan and the way the
// last turn ended are read from the transcript itself.

interface StoredChat {
  appSessionId: string;
  providerSessionId: string;
  path: string;
  /** Where its last indexed message ends; nothing past it is read. */
  sizeBytes: number;
  title: string;
}

const MAY_SAY_SO =
  /\b(?:later|next|afterwards|eventually|some ?day|at some point|still|forget|remind|leave|left|skip\w*|park\w*|defer\w*|postpone\w*|blocked|to-?do|undone|follow-?ups?|not (?:yet )?(?:covered|done|built|implemented|included|wired|started|finished)|after (?:this|that)|in (?:a|another|the next) )/i;
const LONGEST_QUOTE = 200;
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
    for (const [index, message] of messages.entries()) {
      // Of an agent's messages, only the one that closed its turn says where things stand.
      const closing = message.author === 'user' || messages.at(index + 1)?.author !== 'agent';
      if (!closing || appWrote(message) || !MAY_SAY_SO.test(message.text)) continue;
      const event = await messageAt(file, chat, message);
      if (!event?.text) continue;
      for (const { kind, subject, quote } of saidTasks(message.author, event.text))
        signals.push(signalOf(chat, event, message.author, { kind, subject, quote }));
    }
    const start = Math.max(0, chat.sizeBytes - TAIL_BYTES);
    const lines = (await read(file, start, chat.sizeBytes - start)).split('\n');
    // The first line of a tail starts midway.
    return [...signals, ...tailTasks(chat, start > 0 ? lines.slice(1) : lines)];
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

// A plan's own housekeeping is no reason to go back to a chat.
const CHORE =
  /^(?:re-?run|run|verify|test|check|commit|push|ship|release|add(?:\/update)? tests|open|report|summari[sz]e|clean ?up|review|document|deliver|finali[sz]e|wait|monitor|validate|confirm|typecheck|lint|rebase|merge|read|inspect|explore|investigate|publish|write (?:a |the )?(?:note|report|summary)|understand|gather|wrap|record|capture|final|full|self-review|draft|prepare|send|tell|ask|update (?:the )?(?:docs?|pr|description|plan))\b/i;
// Turns the user ended, or that ended well. Anything else stopped the work.
const EXPECTED_ENDINGS = new Set(['completed', 'cancelled', 'permission_rejected']);
const ALL_DONE =
  /\b(?:all (?:done|set|complete)|everything(?: is|'s)? (?:done|complete|in place)|done|finished|complete|merged|shipped)\b/i;

interface ChatEnd {
  plan?: { event: TranscriptEvent; steps: string[]; started: boolean };
  prompt?: TranscriptEvent;
  /** The last turn stopped on an error. */
  failed: boolean;
  /** The agent's last words, when nothing was asked since. */
  closing: string;
}

function endOf(chat: StoredChat, lines: readonly string[]): ChatEnd {
  const end: ChatEnd = { failed: false, closing: '' };
  for (const line of lines) {
    const outcome = /^\{"type":"agent_turn_outcome".*?"reason":"(\w+)"/.exec(line)?.[1];
    if (outcome && !EXPECTED_ENDINGS.has(outcome)) end.failed = true;
    for (const event of eventsOf(chat, line)) {
      const steps = planSteps(event);
      if (steps) end.plan = { event, ...steps };
      else if (event.kind === 'error') end.failed = true;
      else if (event.kind === 'text' && event.text) {
        end.failed = false;
        if (event.author === 'user') end.prompt = event;
        end.closing = event.author === 'user' ? '' : event.text;
      }
    }
  }
  return end;
}

function tailTasks(chat: StoredChat, lines: readonly string[]): TaskSignal[] {
  const { plan, prompt, failed, closing } = endOf(chat, lines);
  const signals: TaskSignal[] = [];
  const step = plan?.steps.find((text) => startsWithVerb(text) && !CHORE.test(text));
  // A plan nobody ticked off proves nothing once the agent says it is done.
  if (plan?.started && step && !ALL_DONE.test(closing) && !mayHoldSecret(step))
    signals.push(signalOf(chat, plan.event, 'agent', { kind: 'plan', subject: step, quote: step }));
  const asked = failed && !mayHoldSecret(chat.title) ? prompt : undefined;
  if (asked?.text && !appWrote({ author: 'user', text: asked.text })) {
    const quote = mayHoldSecret(asked.text) ? '' : (sentencesOf(asked.text).at(0) ?? '');
    const title = `Continue “${shortTitle(chat.title)}”`;
    signals.push(
      signalOf(chat, asked, 'user', { kind: 'broken', subject: chat.title, title, quote }),
    );
  }
  return signals;
}

/** The steps a plan update leaves open, and whether any was finished. */
function planSteps(event: TranscriptEvent): { steps: string[]; started: boolean } | undefined {
  const args = withTodoSnapshot(event).toolArgs as { todos?: unknown } | undefined;
  if (event.kind !== 'tool_call' || !/todo/i.test(event.toolName ?? '')) return undefined;
  if (typeof args?.todos !== 'string') return undefined;
  const open = [...args.todos.matchAll(/^\d+\.\s*\[(?:pending|in_progress)\]\s*(.+)$/gm)];
  return {
    steps: open.map(([, text]) => text.trim()),
    started: args.todos.includes('[completed]'),
  };
}

function signalOf(
  chat: StoredChat,
  event: TranscriptEvent,
  author: 'user' | 'agent',
  said: Pick<TaskSignal, 'kind' | 'subject' | 'quote' | 'title'>,
): TaskSignal {
  return {
    ...said,
    quote:
      said.quote.length > LONGEST_QUOTE ? `${said.quote.slice(0, LONGEST_QUOTE)}…` : said.quote,
    author,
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
