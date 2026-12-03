import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent } from '@droidex/protocol';
import { initialState, type AppState } from '../hooks/useStore';
import { textEvent } from '../test/textEvent';
import { childSummary } from '../test/childSummary';
import { sessionSummary } from '../test/sessionSummary';
import {
  enforceInactiveTranscriptCache,
  INACTIVE_TRANSCRIPT_CACHE_MAX_COST,
} from './inactiveTranscriptCache';

function primaryEvents(appSessionId: string, count: number): TranscriptEvent[] {
  return Array.from({ length: count }, (_, index) =>
    textEvent(`${appSessionId}-${index}`, { appSessionId, ts: index }),
  );
}

function childEvents(
  appSessionId: string,
  childSessionId: string,
  count: number,
): TranscriptEvent[] {
  return Array.from({ length: count }, (_, index) =>
    textEvent(`${childSessionId}-${index}`, {
      appSessionId,
      sourceSessionId: childSessionId,
      role: 'worker',
      ts: index,
    }),
  );
}

function inactiveSession(appSessionId: string) {
  return sessionSummary(appSessionId, {
    cwd: '/tmp',
    autonomy: 'off',
    phase: 'completed',
    streaming: false,
  });
}

test('an unreleasable evicted child window still charges the inactive cache budget', () => {
  const warm = primaryEvents('warm', 10);
  const pinned = childEvents('pinned', 'child-1', 100);
  const later = primaryEvents('later', 10);
  const state = {
    ...initialState,
    sessions: {
      warm: inactiveSession('warm'),
      pinned: inactiveSession('pinned'),
      later: inactiveSession('later'),
    },
    transcripts: { warm, pinned, later },
    transcriptRetainedCost: {
      warm: 1_024,
      pinned: INACTIVE_TRANSCRIPT_CACHE_MAX_COST - 1,
      later: 1_024,
    },
    historyLoaded: { warm: true, pinned: false, later: true },
    inactiveTranscriptOrder: ['warm', 'pinned', 'later'],
    childSessions: {
      pinned: {
        'child-1': childSummary('pinned', 'child-1', { status: 'completed', modelId: 'model' }),
      },
    },
    childHistory: {
      pinned: {
        'child-1': {
          status: 'paged',
          loadedCount: pinned.length,
          hasMore: true,
          isLoaded: true,
          isLoadingOlder: false,
          olderCursor: 'older',
          isViewportPinned: false,
        },
      },
    },
  } as unknown as AppState;

  const next = enforceInactiveTranscriptCache(state, () => false);

  assert.equal(next.transcripts.pinned.length, pinned.length);
  assert.ok(next.transcripts.later.length < later.length);
});
