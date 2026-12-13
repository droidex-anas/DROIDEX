import test from 'node:test';
import assert from 'node:assert/strict';
import type { TranscriptEvent } from '@droidex/protocol';
import { sessionIsUnread } from '../lib/sessions';
import { estimateTranscriptCost } from '../lib/transcriptWindow';
import { sessionSummary } from '../test/sessionSummary';
import { initialState, reducer, type AppState } from './useStore';

const lead = (updatedAt: number) =>
  sessionSummary('lead', {
    cwd: '/tmp',
    autonomy: 'off',
    phase: 'completed',
    streaming: false,
    projectTools: 'lead-1',
    updatedAt,
  });

const leadUnread = (state: AppState) =>
  !state.projectFeeds.includes('lead') &&
  sessionIsUnread(state.sessions.lead, null, state.sessionLastSeen.lead);

test('a Project lead reads as unread only for replies posted while the user is elsewhere', () => {
  const state: AppState = {
    ...initialState,
    mainView: 'project',
    activeProjectId: 'project-1',
    sessions: { lead: lead(1_000) },
    sessionLastSeen: { lead: 1_000 },
  };

  const shown = reducer(state, { type: 'PROJECT_FEED_SHOWN', appSessionId: 'lead', shown: true });
  const repliedInView = reducer(shown, { type: 'SESSION_UPDATED', session: lead(2_000) });
  const left = reducer(repliedInView, {
    type: 'PROJECT_FEED_SHOWN',
    appSessionId: 'lead',
    shown: false,
  });
  assert.equal(leadUnread(left), false);

  const repliedAway = reducer(left, {
    type: 'SESSION_UPDATED',
    session: lead(Date.now() + 60_000),
  });
  assert.equal(leadUnread(repliedAway), true);
});

const session = (appSessionId: string) =>
  sessionSummary(appSessionId, { cwd: '/tmp', autonomy: 'off', phase: 'running' });

function events(appSessionId: string, count: number): TranscriptEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${appSessionId}-${String(index)}`,
    appSessionId,
    sourceSessionId: 'primary',
    role: 'primary',
    kind: 'text',
    text: `event ${String(index)} ${'payload '.repeat(16)}`,
    ts: index,
  }));
}

test('a Project chat on screen keeps its history when inactive sessions fill the cache', () => {
  const ids = Array.from({ length: 8 }, (_, index) => `session-${index}`);
  const transcripts = Object.fromEntries(ids.map((id) => [id, events(id, 10)]));
  const state: AppState = {
    ...initialState,
    sessions: Object.fromEntries(['worker', ...ids].map((id) => [id, session(id)])),
    sessionOrder: ids,
    activeAppSessionId: null,
    mainView: 'project',
    activeProjectId: 'project-1',
    transcripts,
    transcriptRetainedCost: Object.fromEntries(
      ids.map((id) => [id, estimateTranscriptCost(transcripts[id])]),
    ),
    transcriptViewportPinned: Object.fromEntries(ids.map((id) => [id, true])),
    historyLoaded: Object.fromEntries(ids.map((id) => [id, true])),
    inactiveTranscriptOrder: ids,
  };

  const shown = reducer(state, { type: 'PROJECT_FEED_SHOWN', appSessionId: 'worker', shown: true });
  const loaded = reducer(shown, {
    type: 'SESSION_HISTORY',
    appSessionId: 'worker',
    progress: [],
    transcripts: events('worker', 30),
    mode: 'replace',
  });
  assert.equal(loaded.transcripts.worker.length, 30);
  assert.equal(loaded.historyLoaded.worker, true);

  const hidden = reducer(loaded, {
    type: 'PROJECT_FEED_SHOWN',
    appSessionId: 'worker',
    shown: false,
  });
  assert.deepEqual(hidden.projectFeeds, []);
  assert.equal(hidden.inactiveTranscriptOrder[0], 'worker');
  assert.equal(hidden.transcripts.worker.length, 30);
});
