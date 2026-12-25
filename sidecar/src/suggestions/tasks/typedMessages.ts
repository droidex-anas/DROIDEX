import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { TypedMessage } from '../../library/learnedMemories.js';
import type { ChatTranscript } from './TaskLedger.js';
import type { IndexedMessages } from './indexedMessages.js';
import { appWrote, messageAt } from './readChatTasks.js';
import { LONGEST_TYPED, mayHoldSecret, ownLines } from './taskSignals.js';

export interface TypedPromptsOf {
  appSessionId: string;
  since: number;
  /** Those the user typed by hand, by what `promptHash` makes of them. All that read like the user's own when absent. */
  prompts?: readonly string[];
  /** Its first prompt is a brief, which says nothing for the user. */
  openedWithBrief?: boolean;
  /** When it was copied from another chat. */
  forkedAt?: number;
}

export interface TypedMessagesReply {
  messages: TypedMessage[];
  /** Chats are still being read: ask again. It lets a search in between two reads. */
  pending: boolean;
}

const REPLY_KEPT = 300;
const DAY = 24 * 60 * 60 * 1_000;

/** Tells a typed prompt from everything else a transcript stores as the user's. */
export const promptHash = (text: string): string =>
  createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

/** These prompts as their transcripts hold them, oldest first. */
export async function readTypedMessages(
  transcripts: readonly ChatTranscript[],
  typed: ReadonlyMap<string, TypedPromptsOf>,
  messages: IndexedMessages,
  /** When agents' briefs were sent. */
  briefTimes: ReadonlySet<number>,
): Promise<TypedMessage[]> {
  // A fork repeats what was said before it, at the same times. The chat it was made
  // from comes last and replaces the copies, because its subagents may still work on
  // a prompt, or have reported on it since.
  const found = new Map<string, TypedMessage>();
  const madeAt = ({ appSessionId }: ChatTranscript) => typed.get(appSessionId)?.forkedAt ?? 0;
  for (const transcript of [...transcripts].sort((left, right) => madeAt(right) - madeAt(left))) {
    const wanted = typed.get(transcript.appSessionId);
    if (!wanted) continue;
    for (const message of await readChat(transcript, wanted, messages, briefTimes))
      found.set(`${String(message.ts)}:${message.prompt}`, message);
  }
  return [...found.values()].sort((left, right) => left.ts - right.ts);
}

async function readChat(
  { appSessionId, entry }: ChatTranscript,
  { since, prompts }: TypedPromptsOf,
  messages: IndexedMessages,
  briefTimes: ReadonlySet<number>,
): Promise<TypedMessage[]> {
  const { providerSessionId, path } = entry;
  const typed: TypedMessage[] = [];
  const file = await open(path, 'r');
  try {
    let said = '';
    // The prompt that what the agent says next answers.
    let answered: TypedMessage | undefined;
    // What the agent said before the first of them is from an earlier turn.
    for (const message of messages.of(providerSessionId, since - DAY)) {
      if (message.author === 'agent') {
        said = message.text;
        if (answered) answered.after = endOf(said);
        continue;
      }
      const before = said;
      said = '';
      answered = undefined;
      if (message.ts < since || appWrote(message) || briefTimes.has(message.ts)) continue;
      const written = await messageAt(file, { appSessionId, providerSessionId }, message);
      const whole = written?.text ?? '';
      const prompt = promptHash(whole);
      if (prompts ? !prompts.includes(prompt) : whole.length > LONGEST_TYPED) continue;
      // Without the code and quotes in it.
      const text = ownLines(whole).join('\n').trim();
      if (!text || mayHoldSecret(whole)) continue;
      answered = { appSessionId, prompt, text, ts: message.ts, before: endOf(before) };
      typed.push(answered);
    }
  } finally {
    await file.close();
  }
  return typed;
}

const endOf = (reply: string): string | undefined =>
  reply && !mayHoldSecret(reply) ? reply.slice(-REPLY_KEPT) : undefined;
