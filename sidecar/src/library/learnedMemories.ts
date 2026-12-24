import { z } from 'zod';
import type { MemoryEntry } from '@droidex/protocol';

// What the learning pass asks its model, and what it accepts back. The model
// only proposes: every rule about what may be learned is checked here.

/** Something the user typed into a chat, without code, quotes and pasted text. */
export interface TypedMessage {
  appSessionId: string;
  ts: number;
  text: string;
  /** The end of what the agent said just before, so "no, not like that" makes sense. */
  before?: string;
}

/** A correction heard in one chat so far, or one the user has not answered yet. */
interface HeardCorrection {
  id: string;
  text: string;
}

export interface LearningMaterial {
  /** The repository's name, or undefined for chats without a folder. */
  workspace?: string;
  messages: readonly TypedMessage[];
  memories: readonly MemoryEntry[];
  heard: readonly HeardCorrection[];
  refused: readonly string[];
}

export const LEARNING_INSTRUCTIONS = `You keep the long-term memory of a user's coding assistants. You are given what the user typed in chats that have just finished, and what memory holds. Decide what memory should learn. Most messages teach nothing: an empty list is the usual answer.

Reply with one JSON object and nothing else: {"changes":[...]}. Each change is one of:
{"do":"correct","id":"<memory id>","text":"<the entry as it should read now>","quote":"..."}
{"do":"retire","id":"<memory id>","quote":"..."}
{"do":"add","where":"here"|"everywhere","kind":"rule"|"fact","text":"...","topic":"<one or two words>","quote":"..."}
{"do":"heard","where":"here"|"everywhere","text":"...","quote":"...","same":"<id of a correction heard before, if it is the same one>"}

- "add" a rule only when the user states a lasting one outright ("always", "never", "from now on", "by default").
- "add" a fact when the user states how this repository works and the next chat would need it: where something lives, what a command needs, which tool is used. Facts are always "here".
- "heard" is for a correction of how the assistant works that is not stated as lasting ("no, use the existing button").
- When a message changes something memory holds, "correct" that entry to what holds now, or "retire" it when nothing takes its place. Never add a second one about it, and never use the id of an entry about something else.
- When a message sets something for this repository only and the entry is "everywhere", leave that entry and "add" one "here".
- "here" is this repository, "everywhere" is every chat. Use "everywhere" only when the user's words are not about this repository.
- "quote" is copied exactly from one user message and proves the change. "text" is one plain sentence of at most 200 characters, written as an instruction or a fact.
- Never learn from: a request for the current task or change ("for this PR, skip tests"), a question, anything the assistant said, a secret, or anything about the user as a person.
- Never add what memory holds already, or anything like the entries the user removed.`;

const LONGEST_TEXT = 300;
const LARGEST_MATERIAL = 12_000;
const MOST_CHANGES = 5;

/** The material as the model reads it. */
export function learningPrompt(material: LearningMaterial): string {
  const { workspace, messages, memories, heard, refused } = material;
  return [
    `Repository: ${workspace ?? 'none, so nothing is "here"'}`,
    section(
      'Memory now, as `id | where | kind | text`:',
      memories.map((entry) =>
        [
          entry.id.slice(0, 8),
          entry.scope === 'workspace' ? 'here' : 'everywhere',
          entry.kind,
          entry.text,
        ].join(' | '),
      ),
      LARGEST_MATERIAL,
    ),
    section(
      'Corrections heard before, as `id | text`:',
      heard.map(({ id, text }) => `${id.slice(0, 8)} | ${text}`),
      LARGEST_MATERIAL / 4,
    ),
    section('Entries the user removed:', refused, LARGEST_MATERIAL / 4),
    section(
      'What the user typed, oldest first:',
      messages.map(({ text, before }) =>
        JSON.stringify({ ...(before ? { assistantSaidBefore: before } : {}), user: text }),
      ),
      LARGEST_MATERIAL,
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function section(title: string, lines: readonly string[], room: number): string {
  const kept: string[] = [];
  let left = room;
  for (const line of lines) {
    left -= line.length + 1;
    if (left < 0) break;
    kept.push(line);
  }
  return kept.length > 0 ? [title, ...kept].join('\n') : '';
}

const text = z.string().trim().min(8).max(LONGEST_TEXT);
const quote = z.string().trim().min(8);
const where = z.enum(['here', 'everywhere']);
const changeSchema = z.discriminatedUnion('do', [
  z.object({
    do: z.literal('add'),
    where,
    kind: z.enum(['rule', 'fact']),
    text,
    topic: z.string().max(40).nullish(),
    quote,
  }),
  z.object({ do: z.literal('correct'), id: z.string().min(8), text, quote }),
  z.object({ do: z.literal('retire'), id: z.string().min(8), quote }),
  z.object({
    do: z.literal('heard'),
    where,
    text,
    quote,
    same: z.string().min(8).nullish().catch(null),
  }),
]);

/** A change the user's own words support, and the chat they typed them in. */
export type LearnedChange = z.infer<typeof changeSchema> & { appSessionId: string; saidAt: number };

const LASTING =
  /\b(?:always|never(?! ?mind)|from now on|from here on|going forward|in (?:the )?future|every ?time|whenever|by default|as a rule|don'?t ever|remember)\b/i;
const CHANGED =
  /\b(?:no longer|any ?more|instead|switched|moved|changed|replaced|dropped|stopped|renamed|not .+ now|now (?:use|uses|run|runs|live|lives|is|on)|we (?:now )?use)\b/i;
const FOR_NOW =
  /\b(?:(?:this|that) (?:one|pr|pull request|change|task|time|once|chat|branch|commit|session|test|fix)|(?:for|in|on|with) (?:this|that) file|just (?:this|once|now)|for (?:now|today|the moment)|right now|temporar\w+|until (?:then|later|tomorrow|i))\b/i;
const QUESTION = /\?|^(?:what|where|why|how|who|which)\b/i;
const PERSONAL =
  /\S+@\S+\.\w+|\+?\d[\d ()-]{8,}\d|\bmy (?:wife|husband|partner|girlfriend|boyfriend|kids?|son|daughter|mother|father|mom|dad|family|health|doctor|salary|bank|address|birthday|age|religion)\b/i;

const plain = (words: string): string =>
  words.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/**
 * The model's answer, less everything the user's own words do not support.
 * Throws when it is not an answer at all.
 */
export function supportedChanges(
  answer: string,
  messages: readonly TypedMessage[],
): LearnedChange[] {
  // Some models put the object in a code block and go on to explain it.
  const [json] = answer.slice(answer.indexOf('{')).split('```');
  const { changes } = z.object({ changes: z.array(z.unknown()) }).parse(JSON.parse(json));
  const supported: LearnedChange[] = [];
  for (const raw of changes.slice(0, MOST_CHANGES)) {
    const change = changeSchema.safeParse(raw).data;
    const words = change && plain(change.quote);
    const message = words && messages.find((typed) => plain(typed.text).includes(words));
    if (!message) continue;
    const allowed = withinRules(change, sentenceAround(message.text, change.quote));
    if (allowed)
      supported.push({ ...allowed, appSessionId: message.appSessionId, saidAt: message.ts });
  }
  return supported;
}

function withinRules(
  change: z.infer<typeof changeSchema>,
  said: string,
): z.infer<typeof changeSchema> | undefined {
  if (FOR_NOW.test(said) || PERSONAL.test(said)) return undefined;
  if ('text' in change && PERSONAL.test(change.text)) return undefined;
  switch (change.do) {
    case 'add':
      if (change.kind === 'fact')
        return change.where === 'here' && !QUESTION.test(said) ? change : undefined;
      if (LASTING.test(said)) return change;
      // Not said as a lasting rule, so it counts as a correction heard once.
      return { do: 'heard', where: change.where, text: change.text, quote: change.quote };
    case 'correct':
    case 'retire':
      return LASTING.test(said) || CHANGED.test(said) ? change : undefined;
    case 'heard':
      return change;
  }
}

/** The whole sentence a quote was cut from, so what it left out still counts. */
function sentenceAround(message: string, quoted: string): string {
  const words = plain(quoted);
  const sentences = plain(message).split(/(?<=[.!?;])\s+/);
  return (
    sentences.filter((part) => part.includes(words) || words.includes(part)).join(' ') || words
  );
}
