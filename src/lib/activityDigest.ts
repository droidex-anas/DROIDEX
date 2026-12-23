import type { TranscriptEvent } from '@droidex/protocol';
import { toolMeta, type ToolCat } from './tools';

// A tiny summary of where a chat's conversation stands, derived from its
// transcript. It is what the Activity view needs to say "the model asked you
// something" or "Editing Sidebar.tsx" without holding the transcript itself,
// and it is persisted so the signal survives a restart.
export interface ActivityDigest {
  // Newest timestamp the digest reflects; stale once the session moves past it.
  at: number;
  // The model spoke last and its final sentence is a question.
  awaitingReply: boolean;
  // The model's last sentence, preferring a question.
  snippet: string;
  // What the model was doing when the transcript ends on a tool call.
  activity?: string;
}

const STORAGE_KEY = 'droid-activity-digest';
const MAX_ENTRIES = 200;
const SNIPPET_MAX = 90;

const VERB: Record<ToolCat, string> = {
  read: 'Reading',
  create: 'Creating',
  edit: 'Editing',
  exec: 'Running',
  search: 'Searching',
  web: 'Fetching',
  skill: 'Using skill',
  task: 'Delegating',
  other: 'Working',
};

// Transcript arrays are immutable per store version and referentially stable
// for sessions a commit did not touch, so a WeakMap keyed on the array
// collapses digest recompute to exactly the sessions that received events.
const digestByTranscript = new WeakMap<readonly TranscriptEvent[], ActivityDigest | null>();

export function digestTranscriptMemo(events: readonly TranscriptEvent[]): ActivityDigest | null {
  const cached = digestByTranscript.get(events);
  if (cached !== undefined) return cached;
  const digest = digestTranscript(events);
  digestByTranscript.set(events, digest);
  return digest;
}

function digestTranscript(events: readonly TranscriptEvent[]): ActivityDigest | null {
  if (events.length === 0) return null;
  const lastUser = events.findLastIndex((ev) => ev.role === 'primary' && ev.author === 'user');
  const lastModel = events.findLastIndex(
    (ev) => ev.role === 'primary' && ev.author !== 'user' && ev.kind === 'text' && ev.text?.trim(),
  );
  const prose = proseTail(lastModel >= 0 ? (events[lastModel].text ?? '') : '');
  const last = events[events.length - 1];
  return {
    at: Math.max(last.ts, last.endTs ?? 0),
    // A question earlier in the message that the model went on past is not
    // one it waits on.
    awaitingReply: lastModel > lastUser && /[?？]$/.test(prose),
    snippet: lastSentence(prose),
    // Only a tool call at the very tail is still running.
    activity: last.kind === 'tool_call' && last.role === 'primary' ? describeTool(last) : undefined,
  };
}

/** What a tool call is doing, in a few words: "Reading Sidebar.tsx". */
export function describeTool(ev: TranscriptEvent): string {
  const { cat, detail } = toolMeta(ev.toolName, ev.toolArgs);
  // An unknown tool's argument is often a selector or raw input, not words to read.
  if (cat === 'other') return VERB.other;
  // A file by its name; a command as it is, past the `cd` it opens with.
  const shown = cat === 'exec' ? detail.replace(/^cd \S+ && /, '') : detail.split('/').pop();
  return `${VERB[cat]} ${shown ?? ''}`.trim();
}

// The digest only ever returns a 90-character tail snippet, so scanning the
// whole growing message per store commit is quadratic cost for nothing. But
// bounding before stripping fences inverts the output for a normal model shape
// — a question followed by a long generated code block — because the fence
// eats the window and its contents read as prose. The raw window is therefore
// wide enough to span realistic trailing fences; fences are stripped first and
// the sentence scan is then bounded on the remaining prose. A single trailing
// fence larger than the raw window still hides what came before it; that shape
// is rare enough for a 90-character preview.
const LAST_SENTENCE_RAW_WINDOW_CHARS = 49152;
const LAST_SENTENCE_SCAN_CHARS = 8192;

// The end of a message as plain prose: code fences and markdown noise
// stripped so it reads well on one sidebar line.
function proseTail(text: string): string {
  const rawWindow =
    text.length > LAST_SENTENCE_RAW_WINDOW_CHARS
      ? text.slice(-LAST_SENTENCE_RAW_WINDOW_CHARS)
      : text;
  const unfenced = rawWindow.replace(/```[\s\S]*?```/g, ' ');
  const scanned =
    unfenced.length > LAST_SENTENCE_SCAN_CHARS
      ? unfenced.slice(-LAST_SENTENCE_SCAN_CHARS)
      : unfenced;
  return scanned
    .replace(/[`*_>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// The last sentence of a message's prose, preferring its last question.
function lastSentence(plain: string): string {
  if (!plain) return '';
  const sentences = plain.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [plain];
  // A period inside code or brackets ("`.` and `..`)") cuts a sentence in two,
  // and either half alone reads as noise. Drop the leading punctuation such a
  // cut leaves behind and keep only pieces long enough to say something.
  const readable = sentences
    .map((sentence) => sentence.replace(/^[^A-Za-z0-9"'([]+/, '').trim())
    .filter((sentence) => sentence.split(/\s+/).length >= 3);
  const candidates = readable.length > 0 ? readable : [plain];
  const pick = [...candidates].reverse().find((s) => s.endsWith('?')) ?? candidates.at(-1);
  return clip((pick ?? plain).trim());
}

function clip(text: string): string {
  if (text.length <= SNIPPET_MAX) return text;
  const cut = text.slice(0, SNIPPET_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > SNIPPET_MAX * 0.6 ? cut.slice(0, space) : cut}…`;
}

export function loadActivityDigests(
  storage: Pick<Storage, 'getItem'>,
): Record<string, ActivityDigest> {
  try {
    const value: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const digests: Record<string, ActivityDigest> = {};
    for (const [id, entry] of Object.entries(value)) {
      if (isDigest(entry)) digests[id] = entry;
    }
    return digests;
  } catch {
    return {};
  }
}

export function saveActivityDigests(
  storage: Pick<Storage, 'setItem'>,
  digests: Record<string, ActivityDigest>,
): void {
  const bounded = Object.entries(digests)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_ENTRIES);
  storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(bounded)));
}

function isDigest(value: unknown): value is ActivityDigest {
  if (!value || typeof value !== 'object') return false;
  const { at, awaitingReply, snippet, activity } = value as Record<string, unknown>;
  return (
    typeof at === 'number' &&
    Number.isFinite(at) &&
    typeof awaitingReply === 'boolean' &&
    typeof snippet === 'string' &&
    (activity === undefined || typeof activity === 'string')
  );
}
