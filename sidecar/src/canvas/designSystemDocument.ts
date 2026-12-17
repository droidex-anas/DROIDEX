// A design system version as a document the user reads and edits (design system
// documents spec §2): ordered sections of notes, token groups, previews and
// assets. Shared limits and schemas live in @droidex/protocol.

import {
  CANONICAL_SECTION_ORDER,
  DOCUMENT_LIMITS,
  TOKEN_KINDS,
  type DocumentSection,
} from '@droidex/protocol';

export { CANONICAL_SECTION_ORDER, DOCUMENT_LIMITS, TOKEN_KINDS };
export type TokenSectionKind = (typeof TOKEN_KINDS)[number];
export type { DocumentSection };
export {
  documentIdSchema,
  documentSectionsSchema,
  tokenNameSchema,
  tokenValueSchema,
} from '@droidex/protocol/wire';

type DocumentItem = DocumentSection['items'][number];

/** The tokens the compiler injects per mode; a single-value token gives both modes its value. */
export function kitModes(sections: DocumentSection[]): {
  light: Record<string, string>;
  dark: Record<string, string>;
} {
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  for (const section of sections) {
    for (const item of section.items) {
      if (item.kind !== 'group') continue;
      for (const token of item.tokens) {
        light[token.name] = 'value' in token ? token.value : token.light;
        dark[token.name] = 'value' in token ? token.value : token.dark;
      }
    }
  }
  return { light, dark };
}

/**
 * The document's text as the agent reads it, in document order: section
 * titles, notes, then the usage notes of tokens and previews. Tokens without a
 * note are already in the brief's name list, so they are not repeated.
 */
export function kitGuidance(name: string, sections: DocumentSection[]): string {
  const blocks = [`# ${name}`];
  for (const section of sections) {
    blocks.push(`## ${section.title}`);
    let usage: string[] = [];
    for (const item of section.items) {
      if (item.kind !== 'note') {
        usage.push(...usageNotes(item));
        continue;
      }
      if (usage.length > 0) blocks.push(usage.join('\n'));
      usage = [];
      blocks.push(`### ${item.label}\n\n${item.body}`);
    }
    if (usage.length > 0) blocks.push(usage.join('\n'));
  }
  return blocks.join('\n\n');
}

/**
 * What the 16 KiB text cap counts: the notes and usage notes `kitGuidance`
 * passes on, without the headings it adds around them.
 */
export function writtenTextBytes(sections: DocumentSection[]): number {
  let bytes = 0;
  for (const section of sections)
    for (const item of section.items) {
      if (item.kind === 'note') bytes += Buffer.byteLength(item.body, 'utf8');
      if (item.kind === 'group')
        for (const token of item.tokens) bytes += Buffer.byteLength(token.note ?? '', 'utf8');
      if (item.kind === 'preview') bytes += Buffer.byteLength(item.note ?? '', 'utf8');
    }
  return bytes;
}

/** The label of the note that costs the agent the most, for a refusal to name. */
export function largestNote(sections: DocumentSection[]): string | null {
  let largest: { label: string; bytes: number } | null = null;
  for (const section of sections)
    for (const item of section.items) {
      if (item.kind !== 'note') continue;
      const bytes = Buffer.byteLength(item.body, 'utf8');
      if (!largest || bytes > largest.bytes) largest = { label: item.label, bytes };
    }
  return largest?.label ?? null;
}

/**
 * Sets every note's author from who saved (§2): a note whose label and body
 * match the base note with its id keeps that author; any other is the saver's.
 */
export function withNoteAuthors(
  sections: DocumentSection[],
  base: DocumentSection[],
  author: 'user' | 'agent',
): DocumentSection[] {
  const before = new Map<string, Extract<DocumentItem, { kind: 'note' }>>();
  for (const section of base)
    for (const item of section.items) if (item.kind === 'note') before.set(item.id, item);
  const authored = structuredClone(sections);
  for (const section of authored)
    for (const item of section.items) {
      if (item.kind !== 'note') continue;
      const earlier = before.get(item.id);
      const unchanged = earlier?.label === item.label && earlier.body === item.body;
      item.author = unchanged ? earlier.author : author;
    }
  return authored;
}

function usageNotes(item: DocumentItem): string[] {
  if (item.kind === 'group')
    return item.tokens.flatMap((token) => (token.note ? [usageLine(token.name, token.note)] : []));
  if (item.kind === 'preview' && item.note) return [usageLine(item.title, item.note)];
  return [];
}

// A usage note can run to several lines; indenting them keeps it inside its list item.
function usageLine(subject: string, note: string): string {
  return `- ${subject}: ${note.replace(/\n(?=.)/g, '\n  ')}`;
}

/** Inserts a section before the first one that comes after it in the canonical order. */
export function insertSection(
  sections: DocumentSection[],
  section: DocumentSection,
): DocumentSection[] {
  const rank = CANONICAL_SECTION_ORDER.indexOf(section.kind);
  const at = sections.findIndex(
    (existing) => CANONICAL_SECTION_ORDER.indexOf(existing.kind) > rank,
  );
  if (at === -1) return [...sections, section];
  return [...sections.slice(0, at), section, ...sections.slice(at)];
}
