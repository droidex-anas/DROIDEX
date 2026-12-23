import { getLocalStorage } from '../../lib/localStorage';
import {
  composerDraftIsEmpty,
  composerDraftTextChars,
  MAX_PERSISTED_DRAFT_ITEMS,
  MAX_PERSISTED_DRAFT_TEXT_CHARS,
  type ComposerDraft,
  type ComposerDrafts,
} from './composerDrafts';

const STORAGE_KEY = 'droid-composer-drafts';
const MAX_STORED_CHARS = 256 * 1024;
const SAVE_DELAY_MS = 250;

function withinPersistedLimits(draft: ComposerDraft): boolean {
  const items = [
    draft.pastedTexts,
    draft.attachedFiles,
    draft.images,
    draft.pastedFiles,
    draft.activeSkills,
  ];
  return (
    composerDraftTextChars(draft) <= MAX_PERSISTED_DRAFT_TEXT_CHARS &&
    items.every((item) => item.length <= MAX_PERSISTED_DRAFT_ITEMS)
  );
}

export function serializeComposerDrafts(drafts: ComposerDrafts): string {
  let serializedLength = '{"version":1,"drafts":{}}'.length;
  const kept: string[] = [];
  for (const [key, draft] of Object.entries(drafts).reverse()) {
    if (!draft || composerDraftIsEmpty(draft) || !withinPersistedLimits(draft)) continue;
    const serializedKey = JSON.stringify(key);
    const serializedDraft = JSON.stringify(draft);
    const addedLength = serializedKey.length + serializedDraft.length + (kept.length ? 2 : 1);
    if (serializedLength + addedLength > MAX_STORED_CHARS) continue;
    serializedLength += addedLength;
    kept.push(`${serializedKey}:${serializedDraft}`);
  }
  return `{"version":1,"drafts":{${kept.reverse().join()}}}`;
}

export function saveComposerDraftsNow(drafts: ComposerDrafts): void {
  try {
    getLocalStorage()?.setItem(STORAGE_KEY, serializeComposerDrafts(drafts));
  } catch {
    // A full or denied store loses restart persistence, never the live draft.
  }
}

let pending: ComposerDrafts | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

export function flushComposerDrafts(drafts: ComposerDrafts | null = pending): void {
  if (timer) clearTimeout(timer);
  timer = null;
  pending = null;
  if (drafts) saveComposerDraftsNow(drafts);
}

export function saveComposerDrafts(drafts: ComposerDrafts): void {
  pending = drafts;
  if (timer !== null) return;
  timer = setTimeout(flushComposerDrafts, SAVE_DELAY_MS);
}
