import { open } from 'node:fs/promises';
import type { TypedMessage } from '../../library/learnedMemories.js';
import type { ChatTranscript } from './TaskLedger.js';
import type { IndexedMessages } from './indexedMessages.js';
import { appWrote, messageAt } from './readChatTasks.js';
import { LONGEST_TYPED, mayHoldSecret, ownLines } from './taskSignals.js';

// What memory could learn is a lasting rule, a correction, or a word on how the
// repository works. A chat with none of these words is not worth a model's time.
const MAY_TEACH =
  /\b(?:always|never|from now on|going forward|every ?time|whenever|by default|as a rule|future|remember|don'?t|do not|stop|instead|wrong|again|shouldn'?t|should not|prefer|no longer|any ?more|switched|moved|renamed|replaced|we (?:now )?use|this (?:repo|repository|project|app) (?:uses|is|has)|lives? in|runs? (?:with|on))\b/i;
const BEFORE = 300;
const MOST_MESSAGES = 30;
const DAY = 24 * 60 * 60 * 1_000;

/** What the user typed in these chats since the given times, oldest first, if it may teach memory anything. */
export async function readTypedMessages(
  transcripts: readonly ChatTranscript[],
  since: ReadonlyMap<string, number>,
  messages: IndexedMessages,
): Promise<TypedMessage[]> {
  const typed: TypedMessage[] = [];
  for (const transcript of transcripts) {
    const after = since.get(transcript.appSessionId);
    if (after !== undefined) typed.push(...(await readChat(transcript, after, messages)));
  }
  return typed.sort((left, right) => left.ts - right.ts).slice(-MOST_MESSAGES);
}

async function readChat(
  { appSessionId, entry }: ChatTranscript,
  after: number,
  messages: IndexedMessages,
): Promise<TypedMessage[]> {
  const { providerSessionId, path } = entry;
  // A chat DROIDEX opened with its own prompt is not the user talking.
  const opener = messages.first(providerSessionId);
  if (!opener || appWrote(opener)) return [];
  const typed: TypedMessage[] = [];
  const file = await open(path, 'r');
  try {
    let said = '';
    // What the agent said before the first of them is from an earlier turn.
    for (const message of messages.of(providerSessionId, after - DAY)) {
      if (message.author === 'agent') {
        said = message.text;
        continue;
      }
      const before = said;
      said = '';
      if (message.ts < after || appWrote(message) || !MAY_TEACH.test(message.text)) continue;
      const written = await messageAt(file, { appSessionId, providerSessionId }, message);
      const text = ownWords(written?.text ?? '');
      if (!MAY_TEACH.test(text)) continue;
      typed.push({
        appSessionId,
        text,
        ts: message.ts,
        ...(before && !mayHoldSecret(before) ? { before: before.slice(-BEFORE) } : {}),
      });
    }
  } finally {
    await file.close();
  }
  return typed;
}

// Nothing of a message that is mostly pasted in, or that may hold a secret.
function ownWords(text: string): string {
  if (text.length > LONGEST_TYPED || mayHoldSecret(text)) return '';
  return ownLines(text).join('\n').trim();
}
