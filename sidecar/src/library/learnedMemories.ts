import { z } from 'zod';
import type { MemoryEntry } from '@droidex/protocol';

// What the learning pass asks its model, and what it accepts back. The model
// only proposes: every rule about what may be learned is checked here.

/** A prompt the user typed by hand, without code and quotes. */
export interface TypedMessage {
  appSessionId: string;
  /** Which of the chat's typed prompts it is. */
  prompt: string;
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
- "heard" is for a correction of how the assistant works that is not stated as lasting ("no, use the existing button"). When it is one heard before, report it again with that one's id in "same": hearing it twice is what counts.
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
        JSON.stringify({
          ...(before && !PERSONAL.test(before) ? { assistantSaidBefore: before } : {}),
          user: text,
        }),
      ),
      // The reader hands over no more than fits.
      Infinity,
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

// On one line, as memory keeps it.
const text = z
  .string()
  .transform((words) => words.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(8).max(LONGEST_TEXT));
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

/** A change the user's own words support, and where they typed them. */
export type LearnedChange = z.infer<typeof changeSchema> & {
  appSessionId: string;
  saidAt: number;
  /** The whole message the quote is from. */
  said: string;
  /** They said it of this repository, so it changes nothing kept for every chat. */
  onlyHere: boolean;
};

// What memory could learn is a lasting rule, a correction, or a word on how the
// repository works. A prompt with none of these words is not worth a model's time.
const MAY_TEACH =
  /\b(?:always|never|from now on|going forward|every ?time|whenever|by default|as a rule|future|remember|don'?t|do not|stop|instead|wrong|again|shouldn'?t|should not|prefer|no longer|any ?more|switched|moved|renamed|replaced|we (?:now )?use|this (?:repo|repository|project|app) (?:uses|is|has)|lives? in|runs? (?:with|on))\b/i;
const LASTING =
  /\b(?:always|never(?! ?mind)|from now on|from here on|going forward|in (?:the )?future|every ?time|whenever|by default|as a rule|don'?t ever|remember)\b/i;
const CHANGED =
  /\b(?:no longer|any ?more|instead|switched|moved|changed|replaced|dropped|stopped|renamed|not .+ now|now (?:use|uses|run|runs|live|lives|is|on)|we (?:now )?use)\b/i;
const FOR_NOW =
  /\b(?:(?:this|that) (?:one|pr|pull request|change|task|time|once|chat|branch|commit|session|test|fix)|(?:for|in|on|with) (?:this|that) file|just (?:this|once|now)|for (?:now|today|the moment)|right now|temporar\w+|until (?:then|later|tomorrow|i))\b/i;
const QUESTION = /\?|^(?:what|where|why|how|who|which)\b/i;
const HERE = /\bthis (?:repo|repository|project|app|codebase|folder)\b|\bhere\b(?! on\b)/i;
// Telling the assistant what to do is a correction, not a word on how the repository works.
const DIRECTIVE =
  /^(?:(?:no|ok|okay|and|but|so|please|just|actually|again)[\s,]+)*(?:use|run|do|don'?t|do not|stop|keep|put|write|make|prefer|avoid|add|remove|try|remember to)\b/i;
const PERSONAL =
  /\S+@\S+\.\w+|\+?\d[\d ()-]{8,}\d|\bi (?:live|was born|grew up)\b|\bi(?:'m| am) (?:a|an|from|\d+)\b|\bmy (?:name|age|wife|husband|partner|girlfriend|boyfriend|kids?|son|daughter|mother|father|mom|dad|family|health|doctor|salary|bank|address|birthday|age|religion)\b/i;

/** Whether a prompt may be put to the model at all. */
export const mayTeach = (prompt: string): boolean =>
  MAY_TEACH.test(prompt) && !PERSONAL.test(prompt);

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
    if (!change) continue;
    const words = plain(change.quote);
    const inChats = new Set<string>();
    // The same words in two chats are two corrections, though the model reports one.
    for (const { appSessionId, text: said, ts: saidAt } of messages) {
      if (inChats.has(appSessionId) || !plain(said).includes(words)) continue;
      inChats.add(appSessionId);
      const sentence = sentenceAround(said, words);
      const allowed = withinRules(change, sentence);
      if (!allowed) continue;
      const onlyHere = HERE.test(sentence);
      supported.push({ ...allowed, appSessionId, said, saidAt, onlyHere });
    }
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
      if (QUESTION.test(said)) return undefined;
      if (change.kind === 'fact' && change.where === 'everywhere') return undefined;
      if (change.kind === 'fact' ? !DIRECTIVE.test(said) : LASTING.test(said)) return change;
      // Not said as a lasting rule, so it counts as a correction heard once.
      return { do: 'heard', where: change.where, text: change.text, quote: change.quote };
    case 'correct':
    case 'retire':
      return !QUESTION.test(said) && (LASTING.test(said) || CHANGED.test(said))
        ? change
        : undefined;
    case 'heard':
      return change;
  }
}

/** The whole sentence a quote was cut from, so what it left out still counts. */
function sentenceAround(message: string, words: string): string {
  const sentences = plain(message).split(/(?<=[.!?])\s+/);
  return (
    sentences.filter((part) => part.includes(words) || words.includes(part)).join(' ') || words
  );
}
