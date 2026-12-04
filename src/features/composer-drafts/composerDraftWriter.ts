import { getLocalStorage } from '../../lib/localStorage';
import { composerDraftIsEmpty, type ComposerDraft, type ComposerDrafts } from './composerDrafts';

const STORAGE_KEY = 'droid-composer-drafts';
const MAX_STORED_CHARS = 256 * 1024;
const SAVE_DELAY_MS = 250;

export function serializeComposerDrafts(drafts: ComposerDrafts): string {
  const entries = Object.entries(drafts)
    .filter(
      (entry): entry is [string, ComposerDraft] =>
        entry[1] !== undefined && !composerDraftIsEmpty(entry[1]),
    )
    .reverse();
  const kept: ComposerDrafts = {};
  for (const [key, draft] of entries) {
    kept[key] = draft;
    if (JSON.stringify({ version: 1, drafts: kept }).length > MAX_STORED_CHARS) {
      Reflect.deleteProperty(kept, key);
    }
  }
  return JSON.stringify({ version: 1, drafts: kept });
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
