/* HANDOFF.md as the sidecar writes it (formats.ts renderHandoff): a
   "# T1 handoff" heading, then `key: value` fields whose value may run on
   over the following lines, a continuation that looks like a key indented by
   two spaces. Read here with the same grammar, for the user to read. */

const KEYS = [
  'status',
  'updated',
  'check',
  'summary',
  'changed',
  'decisions',
  'tried and dropped',
  'left',
  'gotchas',
  'question',
] as const;

export type HandoffKey = (typeof KEYS)[number];
export type Handoff = Partial<Record<HandoffKey, string>>;

const HEADING = /^# T[1-9][0-9]* handoff$/;
const KEY_LINE = /^([a-z][a-z ]*[a-z]):(?: |$)(.*)$/;

/** The handoff's fields; undefined for a file that does not follow the grammar. */
export function parseHandoff(text: string): Handoff | undefined {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd());
  const first = lines.findIndex((line) => line.trim());
  if (!HEADING.test(lines[first] ?? '')) return undefined;
  const values = new Map<HandoffKey, string[]>();
  let current: string[] | undefined;
  for (const line of lines.slice(first + 1)) {
    const key = KEY_LINE.exec(line);
    if (key) {
      const name = KEYS.find((known) => known === key[1]);
      if (!name || values.has(name)) return undefined;
      values.set(name, (current = [key[2]]));
    } else if (current) current.push(line.startsWith('  ') ? line.slice(2) : line);
    else if (line.trim()) return undefined;
  }
  return Object.fromEntries([...values].map(([key, value]) => [key, value.join('\n').trim()]));
}

/** Where a worker's handoff lives in the Project folder. */
export function handoffPath(taskId: string, workerId: string): string {
  return `tasks/${taskId}/workers/${workerId}/HANDOFF.md`;
}

/** The file without its "# T1 handoff" heading, for a handoff that does not parse. */
export function handoffBody(text: string): string {
  return text.replace(/^\s*# T[1-9][0-9]* handoff[^\S\n]*\n+/, '').trim();
}

/** A field worth showing: written, and not the word "none". */
export function handoffText(handoff: Handoff, key: HandoffKey): string | undefined {
  const value = handoff[key]?.trim();
  return value && value.toLowerCase() !== 'none' ? value : undefined;
}

/** Something beyond its status and time is written, such as what is left. */
export function handoffSaysMore(handoff: Handoff): boolean {
  return KEYS.some((key) => key !== 'status' && key !== 'updated' && handoffText(handoff, key));
}

/** When it was written, without who wrote it: "Dec 15, 3:04 PM, by the tester (Codex)" reads "Dec 15, 3:04 PM". */
export function handoffWhen(handoff: Handoff): string | undefined {
  const when = handoff.updated?.split(', by ')[0].trim();
  return when === '' ? undefined : when;
}

/** Join wrapped prose while keeping paragraphs and bulleted or numbered lines apart. */
export function handoffProse(value: string): string {
  return value.replace(/([^\n])\n(?=[^\n])(?![^\S\n]*(?:[-*+]|\d+[.)]) )/g, '$1 ');
}

/** A field's `- item` lines; undefined when it is written as prose instead. */
export function handoffItems(value: string): string[] | undefined {
  const items = value.split('\n').filter((line) => line.trim());
  return items.every((item) => item.startsWith('- '))
    ? items.map((item) => item.slice(2).trim())
    : undefined;
}
