import {
  markComposerDraftRemoved,
  takeComposerDraftHydrationMarks,
  writeComposerDraft,
  type ComposerDraft,
  type ComposerDraftKey,
  type ComposerDraftHydrationMarks,
  type ComposerDraftPatch,
  type ComposerDrafts,
} from '../features/composer-drafts/composerDrafts';
import type { Action, AppState } from './useStore';
import { draftTileIds, withComposeTileClosed } from '../features/tabs/tabNavigation';
import { flushComposerDrafts } from '../features/composer-drafts/composerDraftWriter';
import { useEffect } from 'react';

export interface ComposerDraftWriteAction {
  type: 'COMPOSER_EDIT';
  key: ComposerDraftKey;
  update: (draft: ComposerDraft) => ComposerDraftPatch;
}

export function reduceComposerDraftWrite(state: AppState, action: ComposerDraftWriteAction) {
  const key = state.composerDraftAliases[action.key] ?? action.key;
  const composerDrafts = writeComposerDraft(state.composerDrafts, key, action.update);
  return composerDrafts === state.composerDrafts ? state : { ...state, composerDrafts };
}

export function reduceComposerDraftsHydrate(
  state: AppState,
  merge: (current: ComposerDrafts, marks: ComposerDraftHydrationMarks) => ComposerDrafts,
) {
  return {
    ...state,
    composerDrafts: merge(state.composerDrafts, takeComposerDraftHydrationMarks()),
  };
}

// A draft's seeds and its sent compose wait in its tile. Once the tile closes or
// shows something else, that draft is gone: its seeds are dropped and its
// compose forgets the tile, so neither reaches a later draft there.
export function withoutLeftDrafts(state: AppState, previous: AppState): AppState {
  const drafts = draftTileIds(state);
  const left = new Set<string>();
  for (const key of Object.keys(state.composerDrafts)) {
    if (!key.startsWith('draft:')) continue;
    const tileId = key.slice('draft:'.length);
    if (!drafts.includes(tileId)) left.add(tileId);
  }
  for (const tileId of draftTileIds(previous)) {
    if (!drafts.includes(tileId)) left.add(tileId);
  }
  if (left.size === 0) return state;
  for (const tileId of left) markComposerDraftRemoved(`draft:${tileId}`);
  const next: AppState = {
    ...state,
    composerSeeds: state.composerSeeds.filter(
      (seed) => seed.draftTileId === null || !left.has(seed.draftTileId),
    ),
    composerDrafts: withoutTileComposerDrafts(state.composerDrafts, left),
  };
  for (const tileId of left) Object.assign(next, withComposeTileClosed(next, tileId));
  return next;
}

// Owns the draft boot handoff and the last-chance persistence flush so the root
// store does not accumulate composer-storage wiring.
export function useComposerDraftStoreEffects(
  stateRef: { current: AppState },
  dispatch: React.Dispatch<Action>,
): void {
  useEffect(() => {
    let cancelled = false;
    let flush: (() => void) | undefined;
    void import('../features/composer-drafts/composerDraftBoot').then(({ bootComposerDrafts }) => {
      if (!cancelled) {
        bootComposerDrafts(stateRef.current, (merge) => {
          flush = () => {
            flushComposerDrafts(stateRef.current.composerDrafts);
          };
          window.addEventListener('pagehide', flush);
          dispatch({ type: 'COMPOSER_HYDRATE', merge });
        });
      }
    });
    return () => {
      cancelled = true;
      if (!flush) return;
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [stateRef, dispatch]);
}

function pruneComposerDrafts(
  drafts: ComposerDrafts,
  drop: (key: string) => boolean,
): ComposerDrafts {
  let next: ComposerDrafts | null = null;
  for (const key of Object.keys(drafts)) {
    if (!drop(key)) continue;
    markComposerDraftRemoved(key);
    next ??= { ...drafts };
    Reflect.deleteProperty(next, key);
  }
  return next ?? drafts;
}

function withoutTileComposerDrafts(
  drafts: ComposerDrafts,
  tileIds: ReadonlySet<string>,
): ComposerDrafts {
  return pruneComposerDrafts(drafts, (key) => {
    if (!key.startsWith('draft:')) return false;
    return tileIds.has(key.slice('draft:'.length));
  });
}

export function withoutChatComposerDrafts(
  drafts: ComposerDrafts,
  isGone: (appSessionId: string) => boolean,
): ComposerDrafts {
  return pruneComposerDrafts(drafts, (key) => {
    const appSessionId = /^(?:chat|side):(.+)/.exec(key)?.[1];
    return appSessionId !== undefined && isGone(appSessionId);
  });
}
