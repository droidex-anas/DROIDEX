import { PROVIDER_KINDS } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { compactPath, pathFileName } from '../../lib/pathDisplay';
import { formatRelativeTime } from '../../lib/time';
import { humanizeToolName } from '../../lib/tools';

/* How a tool's answer reads as words: a list of records becomes one line per
   record, and each value is said the way a person would say it ("2d ago",
   "Codex", "…/src/app") with its exact form kept for the hover. */

export type Fields = Record<string, unknown>;

export function fieldsOf(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

export function harnessName(value: unknown): string | undefined {
  const kind = PROVIDER_KINDS.find((provider) => provider === value);
  return kind ? PROVIDER_LABELS[kind] : undefined;
}

const HARNESS_KEY = /^(?:harness|provider)$/i;
const ID_KEY = /^(?:id|uuid)$|Id$|_id$/;
const TIME_KEY =
  /^(?:updated|created|started|finished|ended|modified|timestamp|time|date)$|(?:At|Time|Date)$|_(?:at|time|date)$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids say nothing to a reader; they stay in the hover. */
export function isIdField(key: string, value: unknown): boolean {
  return ID_KEY.test(key) || (typeof value === 'string' && UUID.test(value));
}

function timeOf(key: string, value: unknown): number | undefined {
  if (!TIME_KEY.test(key)) return undefined;
  if (typeof value === 'string' && ISO_TIME.test(value)) {
    const at = Date.parse(value);
    return Number.isNaN(at) ? undefined : at;
  }
  // Milliseconds since the epoch, from this century.
  return typeof value === 'number' && value > 1e12 && value < 1e13 ? value : undefined;
}

const PATH_KEY = /(?:^|_)(?:path|folder|cwd|dir|directory|root|file)$|(?:Path|Folder|Dir)$/;
const ABSOLUTE_PATH = /^~?\/[^\n]*\/[^\n]*$/;

// A folder may have spaces in its name, so only a field named for a path may;
// elsewhere a path is one word, never the start of a sentence.
function isPath(key: string, value: string): boolean {
  return ABSOLUTE_PATH.test(value) && (PATH_KEY.test(key) || !/\s/.test(value));
}

export interface Readable {
  text: string;
  /** The exact value, when `text` shortened it. */
  full?: string;
}

/** A scalar as a person says it, or undefined for a list or an object. */
export function readableScalar(
  key: string,
  value: unknown,
  now = Date.now(),
): Readable | undefined {
  if (typeof value === 'boolean') return { text: value ? 'Yes' : 'No' };
  const at = timeOf(key, value);
  if (at !== undefined) {
    const relative = formatRelativeTime(at, now);
    return {
      text: relative === 'now' ? 'Just now' : `${relative} ago`,
      full: new Date(at).toLocaleString(),
    };
  }
  if (typeof value === 'number') return { text: String(value) };
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (HARNESS_KEY.test(key)) return { text: harnessName(text) ?? text };
  if (isPath(key, text)) return { text: compactPath(text), full: text };
  return { text };
}

/* ── Records: a list of like objects, one line each ── */

const TITLE_KEYS = [
  'title',
  'name',
  'label',
  'subject',
  'summary',
  'description',
  'query',
  'text',
  'message',
  'path',
  'url',
];
const STATUS_KEYS = ['status', 'state', 'conclusion', 'delivery'];
// Fields worth a place on the line, in the order they read.
const META_KEYS = ['harness', 'provider', 'model', 'kind', 'type', 'branch', 'folder', 'cwd'];
const META_SHOWN = 3;

export type StatusTone = 'active' | 'attention' | 'quiet';

const ACTIVE = /^(?:working|running|in[ _]progress|started|active|pending|queued|open|busy)$/i;
const ATTENTION =
  /fail|error|block|await|approval|input|interrupt|cancel|denied|conflict|changes requested/i;

export function statusTone(status: string): StatusTone {
  if (ACTIVE.test(status)) return 'active';
  return ATTENTION.test(status) ? 'attention' : 'quiet';
}

export interface RecordLine {
  title: string;
  status?: string;
  meta: string[];
  /** Every field, exact, one per line: what the hover shows. */
  details: string;
}

function textField(record: Fields, keys: string[]): [string, string] | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return [key, value.trim()];
  }
  return undefined;
}

/** The records in a value, when it is a list of objects that each have a name to show. */
export function recordsOf(value: unknown): Fields[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const items: unknown[] = value;
  if (!items.every((item) => item && typeof item === 'object' && !Array.isArray(item)))
    return undefined;
  const records = items.map(fieldsOf);
  return records.every((record) => textField(record, TITLE_KEYS)) ? records : undefined;
}

// A nested value in a hover line: a list joined, an object by its name or its
// fields, so owners and labels stay reachable without their own rows.
function nestedText(value: unknown): string {
  if (Array.isArray(value)) return value.map(nestedText).filter(Boolean).join(', ');
  if (value && typeof value === 'object') {
    const record = fieldsOf(value);
    const name = textField(record, TITLE_KEYS);
    if (name) return name[1];
    return Object.entries(record)
      .map(([key, item]) => [humanizeToolName(key), nestedText(item)].join(' '))
      .filter((line) => !line.endsWith(' '))
      .join(' · ');
  }
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

export function recordLine(record: Fields, now = Date.now()): RecordLine {
  const [titleKey, title] = textField(record, TITLE_KEYS) ?? ['', ''];
  const [statusKey, status] = textField(record, STATUS_KEYS) ?? [];
  const meta: string[] = [];
  let time: string | undefined;
  const details: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    const readable = readableScalar(key, value, now);
    if (!readable?.text) {
      const nested = nestedText(value);
      if (nested) details.push(`${humanizeToolName(key)}: ${nested}`);
      continue;
    }
    details.push(`${humanizeToolName(key)}: ${readable.full ?? readable.text}`);
    if (key === titleKey || key === statusKey || isIdField(key, value)) continue;
    if (timeOf(key, value) !== undefined) time ??= readable.text;
    else if (META_KEYS.includes(key) && meta.length < META_SHOWN)
      meta.push(readable.full ? pathFileName(readable.full) : readable.text);
  }
  return {
    title: readableScalar(titleKey, title, now)?.text ?? title,
    status: status && humanizeToolName(status),
    meta: time ? [...meta, time] : meta,
    details: details.join('\n'),
  };
}
