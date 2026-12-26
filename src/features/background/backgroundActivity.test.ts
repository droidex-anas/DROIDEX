import assert from 'node:assert/strict';
import test from 'node:test';
import type { PullRequestUpdate, TranscriptEvent } from '@droidex/protocol';
import { adaptEvent } from '../../hooks/storeEvents';
import { initialState, reducer } from '../../hooks/useStore';
import { droidWatches } from './backgroundActivity';

function event(id: string, fields: Partial<TranscriptEvent>): TranscriptEvent {
  return {
    id,
    appSessionId: 's1',
    sourceSessionId: 's1',
    role: 'primary',
    ts: 0,
    kind: 'text',
    ...fields,
  };
}

test('Droid watches a pull request until its latest news is that it merged or closed', () => {
  const url = (number: number) => `https://github.com/acme/api/pull/${String(number)}`;
  let state: typeof initialState = {
    ...initialState,
    sessions: {
      s1: {
        appSessionId: 's1',
        provider: 'droid',
        sessionPurpose: 'chat',
        interactionMode: 'auto',
        role: 'primary',
        title: 'Chat',
        goal: '',
        cwd: '/workspace',
        autonomy: 'off',
        phase: 'completed',
        features: [],
        tokensIn: 0,
        tokensOut: 0,
        contextTokens: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    },
  };
  const watched = () => droidWatches(state, 's1').map((update) => update.number);
  const liveUpdate = (ts: number, number: number, change: PullRequestUpdate['change']) =>
    event(`pr-${String(ts)}`, {
      ts,
      kind: 'status',
      pullRequestUpdate: { url: url(number), number, change },
    });

  const history = adaptEvent({
    type: 'session.history',
    appSessionId: 's1',
    progress: [],
    transcripts: [],
    pullRequestUpdates: [
      { ts: 1, update: { url: url(30), number: 30, change: 'other' } },
      { ts: 2, update: { url: url(31), number: 31, change: 'comment' } },
    ],
  });
  assert.ok(history);
  state = reducer(state, history);
  assert.deepEqual(watched(), [30, 31]);

  state = reducer(state, {
    type: 'BATCH',
    actions: [
      { type: 'SESSION_TRANSCRIPT', event: { ...liveUpdate(3, 30, 'merged'), role: 'worker' } },
      { type: 'SESSION_TRANSCRIPT', event: liveUpdate(4, 31, 'closed') },
    ],
  });
  assert.deepEqual(watched(), [30]);
  state = { ...state, transcripts: {} };
  assert.deepEqual(watched(), [30]);
  const project = { ...state.sessions.s1, projectTools: 'lead-5' } as const;
  assert.deepEqual(droidWatches({ ...state, sessions: { s1: project } }, 's1'), []);

  // An older snapshot can finish loading after the live notice.
  state = reducer(state, history);
  assert.deepEqual(watched(), [30]);
  state = reducer(state, { type: 'SESSION_TRANSCRIPT', event: liveUpdate(5, 30, 'merged') });
  assert.deepEqual(watched(), []);
});
