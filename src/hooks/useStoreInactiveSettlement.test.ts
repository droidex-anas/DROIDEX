import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChildSessionSummary, TranscriptEvent } from '@droidex/protocol';
import { INACTIVE_TRANSCRIPT_CACHE_MAX_COST } from '../lib/inactiveTranscriptCache';
import { estimateTranscriptCost } from '../lib/transcriptWindow';
import { initialState, reducer, type AppState } from './useStore';
import { sessionSummary } from '../test/sessionSummary';
import { childSummary } from '../test/childSummary';

const session = (appSessionId: string, streaming: boolean, updatedAt = streaming ? 1 : 2) =>
  sessionSummary(appSessionId, {
    goal: '',
    cwd: '/tmp',
    autonomy: 'off',
    phase: streaming ? 'running' : 'completed',
    streaming,
    updatedAt,
  });

const childSession = (
  parentAppSessionId: string,
  childSessionId: string,
  status: ChildSessionSummary['status'],
) => childSummary(parentAppSessionId, childSessionId, { status, modelId: 'model' });

function events(
  appSessionId: string,
  sourceSessionId: string,
  role: TranscriptEvent['role'],
  count = 1_000,
): TranscriptEvent[] {
  return Array.from({ length: count }, (_, index) => {
    const event: TranscriptEvent = {
      id: `${sourceSessionId}-${index}`,
      appSessionId,
      sourceSessionId,
      role,
      kind: 'text',
      text: `event ${index} ${'payload '.repeat(16)}`,
      ts: index,
    };
    if (index % 100 === 0) event.author = 'user';
    return event;
  });
}

function parentChildRow(ts: number, text = `child ${ts}`): TranscriptEvent {
  return {
    id: `child-${ts}`,
    appSessionId: 'parent',
    sourceSessionId: 'child-a',
    role: 'worker',
    kind: 'text',
    text,
    ts,
  };
}

function stateWithTranscript(
  appSessionId: string,
  transcript: TranscriptEvent[],
  overrides: Partial<AppState>,
): AppState {
  return {
    ...initialState,
    sessionOrder: [appSessionId],
    activeAppSessionId: appSessionId,
    transcripts: { [appSessionId]: transcript },
    transcriptRetainedCost: { [appSessionId]: estimateTranscriptCost(transcript) },
    transcriptViewportPinned: { [appSessionId]: true },
    historyLoaded: { [appSessionId]: true },
    sessionRestore: {
      [appSessionId]: {
        status: 'loaded',
        loadedCount: transcript.length,
        hasMore: false,
      },
    },
    ...overrides,
  };
}

test('a live primary session settling in the background stays warm in the inactive cache', () => {
  const transcript = events('outgoing', 'primary', 'primary');
  let state = stateWithTranscript('outgoing', transcript, {
    sessions: {
      outgoing: session('outgoing', true),
      incoming: session('incoming', false),
    },
    sessionOrder: ['incoming', 'outgoing'],
  });

  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'incoming' });
  assert.equal(state.transcripts.outgoing.length, transcript.length);

  const next = reducer(state, {
    type: 'SESSION_UPDATED',
    session: session('outgoing', false),
  });

  assert.equal(next.transcripts.outgoing, transcript);
  assert.equal(next.historyLoaded.outgoing, true);
  assert.equal(next.sessionRestore.outgoing?.hasMore, false);
});

test('a stale terminal primary update cannot release a newer live transcript', () => {
  const transcript = events('outgoing', 'primary', 'primary');
  const state = stateWithTranscript('outgoing', transcript, {
    sessions: {
      outgoing: session('outgoing', true, 3),
      incoming: session('incoming', false),
    },
    sessionOrder: ['incoming', 'outgoing'],
    activeAppSessionId: 'incoming',
  });

  const next = reducer(state, {
    type: 'SESSION_UPDATED',
    session: session('outgoing', false, 2),
  });

  assert.equal(next.transcripts.outgoing.length, transcript.length);
  assert.equal(next.historyLoaded.outgoing, true);
  assert.equal(next.sessionRestore.outgoing?.hasMore, false);
});

test('an unopened running child settling in the background receives the inactive limit', () => {
  const primary: TranscriptEvent = {
    id: 'primary-0',
    appSessionId: 'parent',
    sourceSessionId: 'primary',
    role: 'primary',
    kind: 'text',
    text: 'parent',
    ts: 0,
  };
  const childTranscript = events('parent', 'child-a', 'worker');
  let state = stateWithTranscript('parent', [primary, ...childTranscript], {
    sessions: {
      parent: session('parent', false),
      incoming: session('incoming', false),
    },
    sessionOrder: ['incoming', 'parent'],
    childSessions: {
      parent: {
        'child-a': childSession('parent', 'child-a', 'running'),
      },
    },
    childRuntime: {
      parent: {
        'child-a': {
          available: true,
          runtimeGeneration: 1,
        },
      },
    },
  });

  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'incoming' });
  assert.equal(state.childHistory.parent, undefined);
  assert.equal(
    state.transcripts.parent.filter((event) => event.sourceSessionId === 'child-a').length,
    childTranscript.length,
  );

  const next = reducer(state, {
    type: 'SESSION_CHILD',
    child: childSession('parent', 'child-a', 'completed'),
    runtimeAvailable: false,
    runtimeGeneration: 2,
  });
  const retained = next.transcripts.parent.filter((event) => event.sourceSessionId === 'child-a');

  assert.ok(retained.length < childTranscript.length);
  assert.equal(retained.at(-1)?.id, childTranscript.at(-1)?.id);
  assert.equal(next.childHistory.parent['child-a'].isLoaded, false);
  assert.equal(next.childHistory.parent['child-a'].isViewportPinned, true);
  assert.equal(next.historyLoaded.parent, true);
});

test('an in-flight older child page survives cold cache eviction contiguously', () => {
  const existingRows = Array.from({ length: 20 }, (_, index) => parentChildRow(index + 100));
  const primaryRows = events('parent', 'primary', 'primary', 2);
  const ids = ['parent', 'cache-1', 'cache-2', 'cache-3'];
  const transcripts: Record<string, TranscriptEvent[]> = {
    parent: [...primaryRows, ...existingRows],
    'cache-1': events('cache-1', 'primary', 'primary', 2),
    'cache-2': events('cache-2', 'primary', 'primary', 2),
    'cache-3': events('cache-3', 'primary', 'primary', 2),
  };
  const heavyCost = Math.floor(INACTIVE_TRANSCRIPT_CACHE_MAX_COST / 3) + 1;
  let state: AppState = {
    ...initialState,
    sessions: Object.fromEntries(ids.map((id) => [id, session(id, false)])),
    sessionOrder: ids,
    activeAppSessionId: 'parent',
    transcripts,
    transcriptRetainedCost: Object.fromEntries(ids.map((id) => [id, heavyCost])),
    transcriptViewportPinned: Object.fromEntries(ids.map((id) => [id, true])),
    historyLoaded: Object.fromEntries(ids.map((id) => [id, true])),
    childSessions: { parent: { 'child-a': childSession('parent', 'child-a', 'completed') } },
    childHistory: {
      parent: {
        'child-a': {
          status: 'paged',
          loadedCount: existingRows.length,
          hasMore: true,
          isLoaded: true,
          isLoadingOlder: false,
          olderCursor: 'before-100',
          isViewportPinned: true,
        },
      },
    },
  };
  state = reducer(state, {
    type: 'CHILD_HISTORY_LOADING_OLDER',
    parentAppSessionId: 'parent',
    childSessionId: 'child-a',
  });
  for (const appSessionId of ids.slice(1)) {
    state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: appSessionId });
  }

  assert.equal(state.historyLoaded.parent, false);
  assert.equal(
    state.transcripts.parent.filter((event) => event.sourceSessionId === 'child-a').length,
    existingRows.length,
  );

  const olderRows = Array.from({ length: 5 }, (_, index) => parentChildRow(index + 95));
  const next = reducer(state, {
    type: 'SESSION_HISTORY',
    appSessionId: 'parent',
    childSessionId: 'child-a',
    progress: [],
    transcripts: olderRows,
    mode: 'prepend',
    olderCursor: 'before-95',
  });
  const timestamps = next.transcripts.parent
    .filter((event) => event.sourceSessionId === 'child-a')
    .map((event) => event.ts);

  assert.deepEqual(
    timestamps,
    Array.from({ length: 25 }, (_, index) => index + 95),
  );
  assert.equal(next.childHistory.parent['child-a'].isLoaded, true);
  assert.equal(next.childHistory.parent['child-a'].isLoadingOlder, false);
  assert.equal(next.childHistory.parent['child-a'].olderCursor, 'before-95');
});

test('a settled child window rejoins cache enforcement after older paging ends', () => {
  const largeText = 'x'.repeat(300 * 1024);
  const existingRows = Array.from({ length: 20 }, (_, index) =>
    parentChildRow(index + 100, largeText),
  );
  const ids = ['parent', 'cache-1', 'cache-2', 'cache-3'];
  const transcripts: Record<string, TranscriptEvent[]> = {
    parent: [...events('parent', 'primary', 'primary', 2), ...existingRows],
    'cache-1': events('cache-1', 'primary', 'primary', 2),
    'cache-2': events('cache-2', 'primary', 'primary', 2),
    'cache-3': events('cache-3', 'primary', 'primary', 2),
  };
  const warmCost = 7 * 1024 * 1024;
  let state: AppState = {
    ...initialState,
    sessions: {
      ...Object.fromEntries(ids.map((id) => [id, session(id, false)])),
      outside: session('outside', false),
    },
    sessionOrder: [...ids, 'outside'],
    activeAppSessionId: 'parent',
    transcripts,
    transcriptRetainedCost: {
      ...Object.fromEntries(ids.map((id) => [id, warmCost])),
      parent: 12 * 1024 * 1024,
    },
    transcriptViewportPinned: {
      ...Object.fromEntries(ids.map((id) => [id, true])),
      'cache-3': false,
    },
    historyLoaded: Object.fromEntries(ids.map((id) => [id, true])),
    childSessions: { parent: { 'child-a': childSession('parent', 'child-a', 'completed') } },
    childHistory: {
      parent: {
        'child-a': {
          status: 'paged',
          loadedCount: existingRows.length,
          hasMore: true,
          isLoaded: true,
          isLoadingOlder: false,
          olderCursor: 'before-100',
          isViewportPinned: true,
        },
      },
    },
  };
  state = reducer(state, {
    type: 'CHILD_HISTORY_LOADING_OLDER',
    parentAppSessionId: 'parent',
    childSessionId: 'child-a',
  });
  for (const appSessionId of ids.slice(1)) {
    state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: appSessionId });
  }

  assert.equal(state.historyLoaded.parent, false);
  assert.equal(
    state.transcripts.parent.filter((event) => event.sourceSessionId === 'child-a').length,
    existingRows.length,
  );

  const olderRows = Array.from({ length: 5 }, (_, index) => parentChildRow(index + 95));
  const settled = reducer(state, {
    type: 'SESSION_HISTORY',
    appSessionId: 'parent',
    childSessionId: 'child-a',
    progress: [],
    transcripts: olderRows,
    mode: 'prepend',
    olderCursor: 'before-95',
  });
  const settledRows = settled.transcripts.parent.filter(
    (event) => event.sourceSessionId === 'child-a',
  );
  assert.deepEqual(
    settledRows.map((event) => event.ts),
    Array.from({ length: 25 }, (_, index) => index + 95),
  );
  assert.equal(settled.childHistory.parent['child-a'].isLoadingOlder, false);

  const pinned = reducer(settled, {
    type: 'TRANSCRIPT_VIEWPORT',
    appSessionId: 'cache-3',
    pinned: true,
  });
  const next = reducer(pinned, { type: 'SET_ACTIVE_SESSION', id: 'outside' });
  const retained = next.transcripts.parent.filter((event) => event.sourceSessionId === 'child-a');
  const inactiveCost = ['cache-1', 'cache-2', 'cache-3', 'parent'].reduce(
    (sum, appSessionId) => sum + (next.transcriptRetainedCost[appSessionId] ?? 0),
    0,
  );

  assert.equal(retained.length, 1);
  assert.equal(retained[0]?.ts, 119);
  assert.equal(next.childHistory.parent['child-a'].isLoaded, false);
  assert.equal(next.childHistory.parent['child-a'].isLoadingOlder, false);
  assert.ok(inactiveCost <= INACTIVE_TRANSCRIPT_CACHE_MAX_COST);
});
