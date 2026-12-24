import type { SkillInfo } from '@droidex/protocol';
import { splitPastedTexts, type PastedText } from '../../lib/pastedText';

/** A chat's, a new chat's tile, or the source chat of a side chat not started yet. */
export type ComposerDraftKey = `chat:${string}` | `draft:${string}` | `side:${string}`;

export interface ComposerDraftPath {
  path: string;
  sequence: number;
}

export interface ComposerDraftImage extends ComposerDraftPath {
  id: string;
}

export interface ComposerDraftPastedFile extends ComposerDraftImage {
  name: string;
}

/** A long paste or a quote, kept whole beside the draft instead of in it. */
export interface ComposerDraftPastedText extends PastedText {
  id: string;
}

export interface ComposerDraft {
  text: string;
  pastedTexts: ComposerDraftPastedText[];
  attachedFiles: ComposerDraftPath[];
  images: ComposerDraftImage[];
  pastedFiles: ComposerDraftPastedFile[];
  activeSkills: SkillInfo[];
  visualizeSelected: boolean;
  nextSequence: number;
}

export interface ComposerDraftHydrationMarks {
  edited: Readonly<Record<string, Readonly<Record<string, true>>>>;
  removed: Readonly<Record<string, true>>;
}

let hydrationPending = true;
const editedDraftFields: Record<string, Record<string, true>> = {};
const removedDraftKeys: Record<string, true> = {};

function markComposerDraftEdited(key: string, fields: readonly string[]): void {
  if (!hydrationPending) return;
  const marks = (editedDraftFields[key] ??= {});
  for (const field of fields) marks[field] = true;
}

export function markComposerDraftRemoved(key: string): void {
  if (hydrationPending) removedDraftKeys[key] = true;
}

export const composerDraftHydrationMarks: ComposerDraftHydrationMarks = {
  edited: editedDraftFields,
  removed: removedDraftKeys,
};

export function takeComposerDraftHydrationMarks(): ComposerDraftHydrationMarks {
  hydrationPending = false;
  return composerDraftHydrationMarks;
}

export type ComposerDrafts = Partial<Record<string, ComposerDraft>>;
export type ComposerDraftPatch = Partial<
  Pick<
    ComposerDraft,
    | 'text'
    | 'pastedTexts'
    | 'attachedFiles'
    | 'images'
    | 'pastedFiles'
    | 'activeSkills'
    | 'visualizeSelected'
    | 'nextSequence'
  >
>;

export function composerDraftKey(appSessionId: string | null, draftTileId: string | null) {
  if (appSessionId) return `chat:${appSessionId}` as const;
  return draftTileId ? (`draft:${draftTileId}` as const) : null;
}

export const MAX_PERSISTED_DRAFT_TEXT_CHARS = 100 * 1024;
export const MAX_PERSISTED_DRAFT_ITEMS = 200;

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = {
  text: '',
  pastedTexts: [],
  attachedFiles: [],
  images: [],
  pastedFiles: [],
  activeSkills: [],
  visualizeSelected: false,
  nextSequence: 0,
};

/** A sent or saved prompt's text as a draft holds it: its words, with the pasted and quoted texts apart. */
export function promptAsDraft(prompt: string): Pick<ComposerDraft, 'text' | 'pastedTexts'> {
  const { text, pastedTexts } = splitPastedTexts(prompt);
  return {
    text,
    pastedTexts: pastedTexts.map((pasted) => ({ ...pasted, id: crypto.randomUUID() })),
  };
}

/** Every character the draft holds as text, typed or pasted. */
export function composerDraftTextChars(draft: Pick<ComposerDraft, 'text' | 'pastedTexts'>): number {
  return draft.pastedTexts.reduce(
    (total, { text, reply = '' }) => total + text.length + reply.length,
    draft.text.length,
  );
}

export function composerDraftIsEmpty(draft: ComposerDraft): boolean {
  return (
    !draft.text &&
    draft.pastedTexts.length === 0 &&
    draft.attachedFiles.length === 0 &&
    draft.images.length === 0 &&
    draft.pastedFiles.length === 0 &&
    draft.activeSkills.length === 0 &&
    !draft.visualizeSelected
  );
}

export function writeComposerDraft(
  drafts: ComposerDrafts,
  key: ComposerDraftKey,
  update: (draft: ComposerDraft) => ComposerDraftPatch,
): ComposerDrafts {
  const current = drafts[key] ?? EMPTY_COMPOSER_DRAFT;
  const patch = update(current);
  const fields = Object.keys(patch);
  // Writers use an empty patch for a no-op; every nonempty patch is an intended edit.
  if (fields.length === 0) return drafts;
  markComposerDraftEdited(key, fields);
  const next: ComposerDraft = {
    ...current,
    ...patch,
  };
  // Empty records are harmless tombstones: submit removes sent attachments before
  // clearing text, and explicit tile/chat lifecycle pruning is what deletes keys.
  const written = { ...drafts };
  Reflect.deleteProperty(written, key);
  written[key] = next;
  return written;
}

export function rekeyComposerDraft(
  drafts: ComposerDrafts,
  from: ComposerDraftKey,
  to: ComposerDraftKey,
): ComposerDrafts {
  const draft = drafts[from];
  if (!draft) return drafts;
  const next = { ...drafts };
  Reflect.deleteProperty(next, from);
  next[to] = draft;
  return next;
}

function composerDraftAttachmentPaths(draft: ComposerDraft): string[] {
  return [...draft.attachedFiles, ...draft.images, ...draft.pastedFiles].map((item) => item.path);
}

export function allComposerDraftAttachmentPaths(drafts: ComposerDrafts): string[] {
  return [
    ...new Set(
      Object.values(drafts)
        .filter((draft): draft is ComposerDraft => draft !== undefined)
        .flatMap(composerDraftAttachmentPaths),
    ),
  ];
}
