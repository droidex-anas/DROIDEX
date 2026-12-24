import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { TypedMessage } from '../../library/learnedMemories.js';
import type { ChatTranscript } from './TaskLedger.js';
import type { IndexedMessages } from './indexedMessages.js';
import { messageAt } from './readChatTasks.js';
import { mayHoldSecret, ownLines } from './taskSignals.js';

/** Prompts of one chat the user typed by hand, by what `promptHash` makes of them. */
export interface TypedPrompts {
  since: number;
  prompts: string[];
}

export type TypedPromptsOf = TypedPrompts & { appSessionId: string };

export interface TypedMessagesReply {
  messages: TypedMessage[];
  /** Chats are still being read: ask again. It lets a search in between two reads. */
  pending: boolean;
}

/** What one question to a small model has room for. The rest waits for the next one. */
export const MOST_MESSAGES = 12;
const BEFORE = 300;
const DAY = 24 * 60 * 60 * 1_000;

/** Tells a typed prompt from everything else a transcript stores as the user's. */
export const promptHash = (text: string): string =>
  createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

/** These prompts as their transcripts hold them, oldest first. */
export async function readTypedMessages(
  transcripts: readonly ChatTranscript[],
  typed: ReadonlyMap<string, TypedPrompts>,
  messages: IndexedMessages,
): Promise<TypedMessage[]> {
  const found: TypedMessage[] = [];
  for (const transcript of transcripts) {
    const wanted = typed.get(transcript.appSessionId);
    if (wanted) found.push(...(await readChat(transcript, wanted, messages)));
  }
  return found.sort((left, right) => left.ts - right.ts).slice(0, MOST_MESSAGES);
}

async function readChat(
  { appSessionId, entry }: ChatTranscript,
  { since, prompts }: TypedPrompts,
  messages: IndexedMessages,
): Promise<TypedMessage[]> {
  const { providerSessionId, path } = entry;
  const typed: TypedMessage[] = [];
  const file = await open(path, 'r');
  try {
    let said = '';
    // What the agent said before the first of them is from an earlier turn.
    for (const message of messages.of(providerSessionId, since - DAY)) {
      if (message.author === 'agent') {
        said = message.text;
        continue;
      }
      const before = said;
      said = '';
      if (message.ts < since) continue;
      const written = await messageAt(file, { appSessionId, providerSessionId }, message);
      const prompt = promptHash(written?.text ?? '');
      if (!prompts.includes(prompt)) continue;
      typed.push({
        appSessionId,
        prompt,
        // Without the code and quotes in it.
        text: ownLines(written?.text ?? '')
          .join('\n')
          .trim(),
        ts: message.ts,
        ...(before && !mayHoldSecret(before) ? { before: before.slice(-BEFORE) } : {}),
      });
    }
  } finally {
    await file.close();
  }
  return typed;
}
