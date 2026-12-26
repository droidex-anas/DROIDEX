import test from 'node:test';
import assert from 'node:assert/strict';
import { INACTIVE_TRANSCRIPT_CACHE_MAX_COST } from '../lib/inactiveTranscriptCache';
import { transcriptRehydrationLimit } from '../lib/transcriptStoreMemory';
import { estimateTranscriptCost } from '../lib/transcriptWindow';
import type { ChildSessionSummary, TranscriptEvent } from '@droidex/protocol';
import { initialState, reducer, type Action, type AppState } from './useStore';
import { sessionSummary } from '../test/sessionSummary';
import { childSummary } from '../test/childSummary';

const session = (appSessionId: string, streaming = false) =>
  sessionSummary(appSessionId, { cwd: '/tmp', autonomy: 'off', phase: 'running', streaming });

function events(appSessionId: string, count: number): TranscriptEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${appSessionId}-${index}`,
    appSessionId,
    sourceSessionId: 'primary',
    role: 'primary',
    kind: 'text',
    text: `event ${index} ${'payload '.repeat(16)}`,
    ts: index,
    ...(index % 100 === 0 ? { author: 'user' as const } : {}),
  }));
}

const childSession = (
  parentAppSessionId: string,
  childSessionId: string,
  role: 'worker' | 'validator' = 'worker',
) =>
  childSummary(parentAppSessionId, childSessionId, { role, status: 'completed', modelId: 'model' });

/** `count` events from one child of the `active` session, ids `<child>-<index>`. */
function childEvents(
  childSessionId: string,
  count: number,
  role: 'worker' | 'validator' = 'worker',
  tsOffset = 0,
): TranscriptEvent[] {
  return events('active', count).map((event, index) => ({
    ...event,
    id: `${childSessionId}-${index}`,
    sourceSessionId: childSessionId,
    role,
    ts: index + tsOffset,
  }));
}

type ChildHistoryEntry = AppState['childHistory'][string][string];

function childHistoryEntry(overrides: Partial<ChildHistoryEntry> = {}): ChildHistoryEntry {
  return {
    status: 'loaded',
    loadedCount: 0,
    hasMore: false,
    isLoaded: true,
    isLoadingOlder: false,
    ...overrides,
  };
}

function releaseViewport(state: AppState): AppState {
  return reducer(state, { type: 'TRANSCRIPT_RELEASE_VIEWPORT', appSessionId: 'active' });
}

function stateWithTranscript(
  appSessionId: string,
  transcript: TranscriptEvent[],
  overrides: Partial<AppState> = {},
): AppState {
  return {
    ...initialState,
    sessions: { [appSessionId]: session(appSessionId) },
    sessionOrder: [appSessionId],
    activeAppSessionId: appSessionId,
    transcripts: { [appSessionId]: transcript },
    transcriptRetainedCost: {
      [appSessionId]: estimateTranscriptCost(transcript),
    },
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

test('viewport release removes only old in-memory events after a settled bottom-pinned turn', () => {
  const transcript = events('active', 4_000);
  const state = stateWithTranscript('active', transcript, {
    historyCursor: { active: 'stale-before-release' },
    transcriptMutations: {
      active: {
        revision: 7,
        baseRevision: 6,
        kind: 'append',
        previousLength: 3_999,
        firstChangedIndex: 3_999,
      },
    },
  });

  const next = releaseViewport(state);

  assert.ok(next.transcripts.active.length < transcript.length);
  assert.equal(next.transcripts.active.at(-1)?.id, transcript.at(-1)?.id);
  assert.equal(next.historyLoaded.active, false);
  assert.equal(next.historyCursor.active, undefined);
  assert.equal(next.sessionRestore.active?.status, 'paged');
  assert.equal(next.sessionRestore.active?.hasMore, true);
  assert.deepEqual(next.transcriptMutations.active, {
    revision: 8,
    baseRevision: 7,
    kind: 'reset',
    previousLength: transcript.length,
    firstChangedIndex: 0,
  });
  assert.equal(
    transcriptRehydrationLimit(next.sessionRestore.active),
    next.transcripts.active.length,
  );
});

test('primary release preserves child-session transcripts owned by separate history', () => {
  const primary = events('active', 4_000);
  const child = childEvents('child-1', 500, 'worker', 0.5);
  const transcript = primary.flatMap((event, index) =>
    index < child.length ? [event, child[index]] : [event],
  );

  const next = releaseViewport(stateWithTranscript('active', transcript));

  assert.ok(next.transcripts.active.length < transcript.length);
  assert.deepEqual(
    next.transcripts.active.filter((event) => event.role === 'worker').map((event) => event.id),
    child.map((event) => event.id),
  );
});

test('emergency release bounds aggregate memory across many smaller child transcripts', () => {
  const childSessions: Record<string, ChildSessionSummary> = {};
  const childHistory: AppState['childHistory']['active'] = {};
  const transcript: TranscriptEvent[] = [];
  for (let childIndex = 0; childIndex < 80; childIndex += 1) {
    const childSessionId = `child-${childIndex}`;
    childSessions[childSessionId] = childSession('active', childSessionId);
    childHistory[childSessionId] = childHistoryEntry({ loadedCount: 400 });
    for (let eventIndex = 0; eventIndex < 400; eventIndex += 1) {
      transcript.push({
        id: `${childSessionId}-${eventIndex}`,
        appSessionId: 'active',
        sourceSessionId: childSessionId,
        role: 'worker',
        kind: 'text',
        text: `child event ${eventIndex}`,
        ts: childIndex * 1_000 + eventIndex,
      });
    }
  }
  const state = stateWithTranscript('active', transcript, {
    childSessions: { active: childSessions },
    childHistory: { active: childHistory },
  });

  const actions = [
    {
      type: 'SESSION_TRANSCRIPT' as const,
      event: {
        id: 'child-0-live',
        appSessionId: 'active',
        sourceSessionId: 'child-0',
        role: 'worker' as const,
        kind: 'text' as const,
        author: 'assistant' as const,
        text: 'live tail',
        ts: 100_000,
      },
    },
    {
      type: 'SESSION_TRANSCRIPT' as const,
      event: {
        id: 'child-1-live',
        appSessionId: 'active',
        sourceSessionId: 'child-1',
        role: 'worker' as const,
        kind: 'text' as const,
        author: 'assistant' as const,
        text: 'second live tail',
        ts: 100_001,
      },
    },
  ];
  const next = reducer(state, { type: 'BATCH', actions });

  assert.equal(next.transcriptMutations.active.kind, 'reset');
  assert.equal(next.transcriptMutations.active.baseRevision, 0);
  // The first event crosses the ceiling and releases to the target; the second
  // then remains live on that retained tail until the ceiling is reached again.
  assert.ok(next.transcripts.active.length <= 1_201);
  for (const childSessionId of Object.keys(childSessions)) {
    const retained = next.transcripts.active.filter(
      (event) => event.sourceSessionId === childSessionId,
    );
    assert.ok(retained.length <= (childSessionId === 'child-1' ? 16 : 15));
    assert.equal(next.childHistory.active[childSessionId].status, 'paged');
    assert.equal(next.childHistory.active[childSessionId].isLoaded, false);
  }
  assert.equal(
    next.transcripts.active.some((event) => event.id === 'child-0-live'),
    true,
  );
  assert.equal(
    next.transcripts.active.some((event) => event.id === 'child-1-live'),
    true,
  );
});

test('viewport release preserves a scrolled-up or live transcript exactly', () => {
  const transcript = events('active', 4_000);
  const scrolled = stateWithTranscript('active', transcript, {
    transcriptViewportPinned: { active: false },
  });
  const live = stateWithTranscript('active', transcript, {
    sessions: { active: session('active', true) },
  });

  assert.equal(releaseViewport(scrolled).transcripts.active, transcript);
  assert.equal(releaseViewport(live).transcripts.active, transcript);
});

test('eviction over the byte budget releases settled child rows through their own history owner', () => {
  const ids = Array.from({ length: 4 }, (_, index) => `session-${index}`);
  const transcripts = Object.fromEntries(
    ids.map((id) => {
      const childId = `${id}-child`;
      return [
        id,
        [
          ...events(id, 2),
          ...events(id, 20).map((event, index) => ({
            ...event,
            id: `${childId}-${index}`,
            role: 'worker' as const,
            sourceSessionId: childId,
          })),
        ],
      ];
    }),
  );
  const heavyCost = Math.floor(INACTIVE_TRANSCRIPT_CACHE_MAX_COST / 3) + 1;
  let state: AppState = {
    ...initialState,
    sessions: Object.fromEntries(ids.map((id) => [id, session(id)])),
    sessionOrder: ids,
    activeAppSessionId: ids[0],
    transcripts,
    transcriptRetainedCost: Object.fromEntries(ids.map((id) => [id, heavyCost])),
    transcriptViewportPinned: Object.fromEntries(ids.map((id) => [id, true])),
    historyLoaded: Object.fromEntries(ids.map((id) => [id, true])),
    childSessions: Object.fromEntries(
      ids.map((id) => [id, { [`${id}-child`]: childSession(id, `${id}-child`) }]),
    ),
  };
  for (const appSessionId of ids.slice(1)) {
    state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: appSessionId });
  }

  const evicted = state.transcripts[ids[0]];
  assert.equal(evicted.filter((event) => event.role === 'primary').length, 1);
  assert.equal(evicted.filter((event) => event.role === 'worker').length, 1);
  assert.equal(state.childHistory[ids[0]][`${ids[0]}-child`].isLoaded, false);
  assert.equal(state.historyLoaded[ids[0]], false);
  assert.equal(state.transcripts[ids[1]], transcripts[ids[1]]);
  assert.equal(state.transcripts[ids[2]], transcripts[ids[2]]);
});

test('agent history stays intact while visible and releases when the reader leaves', () => {
  const primary = events('active', 2);
  const page = childEvents('child-a', 1_400);
  const state = stateWithTranscript('active', primary, {
    sessions: { active: session('active'), other: session('other') },
    childSessions: {
      active: {
        'child-a': childSession('active', 'child-a'),
        'child-b': childSession('active', 'child-b'),
      },
    },
    childHistory: {
      active: { 'child-a': childHistoryEntry({ status: 'loading', isLoaded: false }) },
    },
    utilityPanels: {
      active: {
        open: true,
        activeTabId: 'agents',
        tabs: [
          { id: 'agents', tool: 'agents', label: 'Subagents', agentId: 'child-a' },
          { id: 'files', tool: 'files', label: 'Files' },
        ],
      },
    },
  });
  const history: Action = {
    type: 'SESSION_HISTORY',
    appSessionId: 'active',
    childSessionId: 'child-a',
    progress: [],
    transcripts: page,
    mode: 'replace',
    hasMore: false,
  };
  const loaded = reducer(state, history);
  assert.equal(loaded.selectedChild, null);
  assert.equal(loaded.childHistory.active['child-a'].isLoaded, true);
  assert.deepEqual(
    loaded.transcripts.active.filter((event) => event.sourceSessionId === 'child-a'),
    page,
  );
  const departures: Action[] = [
    { type: 'UPDATE_UTILITY_TAB', tabId: 'agents', agentId: null },
    { type: 'UPDATE_UTILITY_TAB', tabId: 'agents', agentId: 'child-b' },
    { type: 'ACTIVATE_UTILITY_TAB', tabId: 'files' },
    { type: 'CLOSE_UTILITY_TAB', tabId: 'agents' },
    { type: 'SET_UTILITY_PANEL_OPEN', open: false },
    { type: 'OPEN_UTILITY_TOOL', tool: 'browser' },
    { type: 'SET_ACTIVE_SESSION', id: 'other' },
  ];
  for (const action of departures) {
    const next = reducer(loaded, action);
    const retained = next.transcripts.active.filter((event) => event.sourceSessionId === 'child-a');
    assert.equal(next.selectedChild, null);
    assert.deepEqual(
      next.transcripts.active.filter((event) => event.role === 'primary'),
      primary,
    );
    assert.equal(next.childHistory.active['child-a'].isLoaded, false, action.type);
    assert.equal(retained.at(-1)?.id, page.at(-1)?.id);
    assert.ok(retained.length < page.length, action.type);
  }
  const closed = reducer(loaded, { type: 'SET_UTILITY_PANEL_OPEN', open: false });
  assert.equal(reducer(closed, history).childHistory.active['child-a'].isLoaded, false);
  const selected = {
    ...loaded,
    selectedChild: { parentAppSessionId: 'active', childSessionId: 'child-a' },
  };
  const paneClosed = reducer(selected, { type: 'SET_UTILITY_PANEL_OPEN', open: false });
  assert.equal(paneClosed.transcripts.active, selected.transcripts.active);
  assert.equal(paneClosed.childHistory.active['child-a'].isLoaded, true);
});

test('authoritative session removal releases orphaned per-session state', () => {
  const transcript = events('gone', 2);
  const state = stateWithTranscript('gone', transcript, {
    listConfirmedSessionIds: ['gone'],
    transcriptMutations: {
      gone: {
        revision: 1,
        baseRevision: 0,
        kind: 'append',
        previousLength: 0,
        firstChangedIndex: 0,
      },
    },
    progress: { gone: [] },
    childSessions: { gone: {} },
    historyCursor: { gone: 'cursor' },
    utilityPanels: { gone: initialState.utilityPanels.gone },
    inactiveTranscriptOrder: ['gone'],
    sessions: { gone: { ...session('gone'), modelId: 'model', reasoningEffort: 'high' } },
  });

  const next = reducer(state, { type: 'SESSION_LIST', sessions: [] });

  assert.equal(next.transcripts.gone, undefined);
  assert.equal(next.transcriptMutations.gone, undefined);
  assert.equal(next.transcriptRetainedCost.gone, undefined);
  assert.equal(next.progress.gone, undefined);
  assert.equal(next.childSessions.gone, undefined);
  assert.equal(next.historyCursor.gone, undefined);
  assert.equal(next.sessions.gone, undefined);
  assert.deepEqual(next.inactiveTranscriptOrder, []);
});

test('memory pressure releases inactive transcripts and never drops a live turn', () => {
  const settled = events('settled', 2_000);
  const live = events('live', 2_000);
  const state = {
    ...initialState,
    sessions: {
      settled: session('settled', false),
      live: session('live', true),
    },
    sessionOrder: ['settled', 'live'],
    activeAppSessionId: 'live',
    transcripts: { settled, live },
    transcriptRetainedCost: {
      settled: estimateTranscriptCost(settled),
      live: estimateTranscriptCost(live),
    },
    transcriptViewportPinned: { settled: true, live: true },
  };

  const next = reducer(state, { type: 'MEMORY_PRESSURE' });
  assert.ok(next.transcripts.settled.length < settled.length);
  assert.equal(next.transcripts.live.length, live.length);
  assert.equal(next.transcripts.live.at(-1)?.id, live.at(-1)?.id);
});

test('batched child settlements retain mutation provenance before both released windows', () => {
  const first = childSession('active', 'first');
  const second = childSession('active', 'second');
  const transcript = [first, second].flatMap((child) =>
    events('active', 900).map((event) => ({
      ...event,
      id: `${child.childSessionId}-${event.id}`,
      role: child.role,
      sourceSessionId: child.childSessionId,
    })),
  );
  const state = stateWithTranscript('active', transcript, {
    childSessions: {
      active: {
        first: { ...first, status: 'running' },
        second: { ...second, status: 'running' },
      },
    },
    childRuntime: {
      active: {
        first: { available: true, runtimeGeneration: 1 },
        second: { available: true, runtimeGeneration: 1 },
      },
    },
  });
  const next = reducer(state, {
    type: 'BATCH',
    actions: [first, second].map((child) => ({
      type: 'SESSION_CHILD',
      child,
      runtimeAvailable: false,
      runtimeGeneration: 1,
    })),
  });
  assert.ok(next.transcripts.active.length < transcript.length);
  assert.equal(next.childHistory.active.first.status, 'paged');
  assert.equal(next.childHistory.active.second.status, 'paged');
  assert.equal(next.transcriptMutations.active.revision, 2);
  assert.equal(next.transcriptMutations.active.baseRevision, 0);
  assert.equal(next.transcriptMutations.active.previousLength, transcript.length);
  assert.equal(next.transcriptMutations.active.kind, 'reset');
});
