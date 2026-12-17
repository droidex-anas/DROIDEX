import { comparablePath } from '../../../lib/pathComparison';
import { withoutKey } from '../../../lib/records';
import {
  addAnnotation,
  emptyPrReviewDraft,
  removeAnnotation,
  toggleViewedFile,
  updateAnnotationBody,
  type PrLineAnnotation,
  type PrReviewDraft,
} from './prAnnotations';

// Review drafts are per pull request and session-scoped: annotations and
// viewed-file marks are reading state, worthless after a restart, so unlike
// the backlog they are not persisted. The key is the checkout plus number —
// stable before the pull request's metadata loads, unlike its url.
export function prReviewKey(cwd: string, number: number): string {
  return `${comparablePath(cwd)}#${String(number)}`;
}

export type PrReviewAction =
  | { type: 'PR_REVIEW_NOTE_ADD'; key: string; annotation: Omit<PrLineAnnotation, 'id'> }
  | { type: 'PR_REVIEW_NOTE_UPDATE'; key: string; id: string; body: string }
  | { type: 'PR_REVIEW_NOTE_REMOVE'; key: string; id: string }
  | { type: 'PR_REVIEW_NOTES_CLEAR'; key: string }
  | { type: 'PR_FILE_VIEWED_TOGGLE'; key: string; path: string };

export interface PrReviewSlice {
  prReviewDrafts: Record<string, PrReviewDraft | undefined>;
}

function applyDraftUpdate<S extends PrReviewSlice>(
  state: S,
  key: string,
  update: (draft: PrReviewDraft) => PrReviewDraft,
): S {
  const current = state.prReviewDrafts[key] ?? emptyPrReviewDraft;
  const next = update(current);
  if (next === current) return state;
  if (next.annotations.length === 0 && next.viewedFiles.length === 0) {
    if (!(key in state.prReviewDrafts)) return state;
    return { ...state, prReviewDrafts: withoutKey(state.prReviewDrafts, key) };
  }
  return { ...state, prReviewDrafts: { ...state.prReviewDrafts, [key]: next } };
}

export function reducePrReview<S extends PrReviewSlice>(state: S, action: PrReviewAction): S {
  switch (action.type) {
    case 'PR_REVIEW_NOTE_ADD':
      return applyDraftUpdate(state, action.key, (draft) =>
        addAnnotation(draft, action.annotation),
      );
    case 'PR_REVIEW_NOTE_UPDATE':
      return applyDraftUpdate(state, action.key, (draft) =>
        updateAnnotationBody(draft, action.id, action.body),
      );
    case 'PR_REVIEW_NOTE_REMOVE':
      return applyDraftUpdate(state, action.key, (draft) => removeAnnotation(draft, action.id));
    case 'PR_REVIEW_NOTES_CLEAR': {
      const current = state.prReviewDrafts[action.key];
      if (!current || current.annotations.length === 0) return state;
      return applyDraftUpdate(state, action.key, (draft) => ({ ...draft, annotations: [] }));
    }
    case 'PR_FILE_VIEWED_TOGGLE':
      return applyDraftUpdate(state, action.key, (draft) => toggleViewedFile(draft, action.path));
  }
}
