import type { TranscriptEvent } from '@droidex/protocol';
import { appendTranscriptEvents } from '../lib/transcriptStoreMemory';
import {
  aggregateTranscriptMutationBatch,
  observeTranscriptMutationChanges,
  type TranscriptMutation,
} from '../lib/transcriptMutation';
import type { Action, AppState } from './useStore';
import { reduceSessionChildren } from './storeSessionChildren';

export function reduceStoreActionBatch(
  state: AppState,
  actions: readonly Action[],
  reduceAction: (state: AppState, action: Action) => AppState,
): AppState {
  let next = state;
  let pendingTranscriptEvents: TranscriptEvent[] = [];
  let pendingChildren: Extract<Action, { type: 'SESSION_CHILD' }>[] = [];
  const mutationRecords = new Map<string, TranscriptMutation[]>();

  const apply = (updated: AppState): void => {
    observeTranscriptMutationChanges(
      mutationRecords,
      next.transcriptMutations,
      updated.transcriptMutations,
    );
    next = updated;
  };

  const flushTranscriptEvents = (): void => {
    if (pendingTranscriptEvents.length === 0) return;
    apply(appendTranscriptEvents(next, pendingTranscriptEvents));
    pendingTranscriptEvents = [];
  };

  const flushChildren = (): void => {
    if (pendingChildren.length === 0) return;
    apply(reduceSessionChildren(next, pendingChildren));
    pendingChildren = [];
  };

  for (const action of actions) {
    // PR notices also update the session's watch state in the regular reducer.
    if (action.type === 'SESSION_TRANSCRIPT' && !action.event.pullRequestUpdate) {
      flushChildren();
      pendingTranscriptEvents.push(action.event);
      continue;
    }
    flushTranscriptEvents();
    if (action.type === 'SESSION_CHILD') {
      pendingChildren.push(action);
      continue;
    }
    flushChildren();
    apply(reduceAction(next, action));
  }
  flushTranscriptEvents();
  flushChildren();

  const transcriptMutations = aggregateTranscriptMutationBatch(
    state.transcriptMutations,
    next.transcriptMutations,
    mutationRecords,
  );
  return transcriptMutations === next.transcriptMutations ? next : { ...next, transcriptMutations };
}
