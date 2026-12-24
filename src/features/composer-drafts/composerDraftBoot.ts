import type { AppState } from '../../hooks/useStore';
import { reconcilePersistedComposerDrafts } from './composerDraftReconciliation';
import { listSessions } from '../../lib/commands';
import { composerDraftHydrationMarks, type ComposerDraftHydrationMarks } from './composerDrafts';
import { loadComposerDrafts } from './composerDraftStorage';
import type { ComposerDraft, ComposerDraftPatch, ComposerDrafts } from './composerDrafts';

export function mergeHydratedComposerDrafts(
  current: ComposerDrafts,
  persisted: ComposerDrafts,
  marks: ComposerDraftHydrationMarks,
): ComposerDrafts {
  const merged: ComposerDrafts = { ...current };
  for (const key of Object.keys(persisted)) {
    const draft = persisted[key];
    if (!draft || Object.hasOwn(marks.removed, key)) continue;
    const existing = current[key];
    if (!existing) {
      merged[key] = draft;
      continue;
    }
    const fields = marks.edited[key] ?? {};
    const pick = <Field extends keyof ComposerDraftPatch>(field: Field): ComposerDraft[Field] =>
      Object.hasOwn(fields, field) ? existing[field] : draft[field];
    merged[key] = {
      text: pick('text'),
      pastedTexts: pick('pastedTexts'),
      attachedFiles: pick('attachedFiles'),
      images: pick('images'),
      pastedFiles: pick('pastedFiles'),
      activeSkills: pick('activeSkills'),
      visualizeSelected: pick('visualizeSelected'),
      nextSequence: Math.max(existing.nextSequence, draft.nextSequence),
    };
  }
  return merged;
}

export function bootComposerDrafts(
  state: AppState,
  hydrate: (
    merge: (current: ComposerDrafts, marks: ComposerDraftHydrationMarks) => ComposerDrafts,
  ) => void,
): void {
  const persisted = loadComposerDrafts();
  const drafts = mergeHydratedComposerDrafts(
    state.composerDrafts,
    persisted,
    composerDraftHydrationMarks,
  );
  hydrate((current, marks) => mergeHydratedComposerDrafts(current, persisted, marks));
  const hydrated = { ...state, composerDrafts: drafts };
  void reconcilePersistedComposerDrafts(hydrated).catch(() => undefined);
  if (Object.keys(drafts).some((key) => !key.startsWith('draft:'))) listSessions();
}
