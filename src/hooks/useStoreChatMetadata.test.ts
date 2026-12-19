import assert from 'node:assert/strict';
import test from 'node:test';

import { initialState, reducer, type AppState } from './useStore';
import { chatMatchesPullRequest } from '../lib/chatMetadata';
import { sessionSummary } from '../test/sessionSummary';

// The metadata transforms themselves are owned by src/lib/chatMetadata.test.ts.
// This suite covers only the reducer wiring around them.

const makeSession = (appSessionId: string, updatedAt = 1) =>
  sessionSummary(appSessionId, {
    autonomy: 'off',
    phase: 'completed',
    createdAt: updatedAt,
    updatedAt,
  });

function stateWithSessions(...ids: string[]): AppState {
  return {
    ...initialState,
    sessions: Object.fromEntries(ids.map((id) => [id, makeSession(id)])),
    sessionOrder: ids,
    listConfirmedSessionIds: ids,
  };
}

test("the sidecar's organization replaces the window's, keeping its PR links and Design marks", () => {
  const pr = {
    number: 1,
    url: 'https://github.com/o/r/pull/1',
    title: 'PR',
    state: 'OPEN',
    isDraft: false,
    headRefName: null,
  };
  const base: AppState = {
    ...stateWithSessions('s1', 's2'),
    chatMetadata: {
      s1: { pinnedAt: 1, pullRequests: [pr] },
      s2: { displayTitle: 'Cached', design: true },
    },
  };
  // Until the sidecar has taken in this window's older copy, nothing changes.
  assert.equal(reducer(base, { type: 'chats.organization', imported: false, chats: {} }), base);
  const next = reducer(base, {
    type: 'chats.organization',
    imported: true,
    chats: { s2: { archivedAt: 5 } },
  });
  assert.deepEqual(next.chatMetadata, {
    s1: { pullRequests: [pr] },
    s2: { design: true, archivedAt: 5 },
  });
  assert.equal(next.sessions, base.sessions);
});

test('SESSION_LIST prunes orphaned preferences and preserves hidden-chat tombstones', () => {
  // 'gone' was confirmed by a previous listing and has metadata; 'local' was
  // added this run (never list-confirmed) and must survive.
  const base: AppState = {
    ...stateWithSessions('gone', 'deleted', 'unpinned', 'kept'),
    sessions: {
      gone: makeSession('gone'),
      kept: makeSession('kept'),
      local: makeSession('local'),
    },
    sessionOrder: ['gone', 'kept', 'local'],
    chatMetadata: {
      gone: { archivedAt: 100 },
      deleted: { deletedAt: 100 },
      unpinned: { pinnedAt: 100 },
      kept: { pinnedAt: 100 },
      local: { pinnedAt: 200 },
    },
  };
  const next = reducer(base, { type: 'SESSION_LIST', sessions: [makeSession('kept', 2)] });
  assert.deepEqual(next.chatMetadata, {
    gone: { archivedAt: 100 },
    deleted: { deletedAt: 100 },
    kept: { pinnedAt: 100 },
    local: { pinnedAt: 200 },
  });
});

test('detected PR links keep earlier PRs and reject a stale worktree result', () => {
  let state = stateWithSessions('s1', 's2');
  state = {
    ...state,
    sessions: {
      s1: { ...state.sessions.s1, cwd: '/worktree/one' },
      s2: { ...state.sessions.s2, cwd: '/worktree/two' },
    },
  };
  const pr = {
    number: 42,
    url: 'https://github.com/team/repo/pull/42',
    title: 'Sidebar',
    state: 'OPEN',
    isDraft: false,
    headRefName: 'sidebar',
  };
  const action = {
    type: 'LINK_CHATS_PR' as const,
    appSessionIds: ['s1', 's2'],
    cwd: '/worktree/one',
    pr,
  };
  assert.equal(reducer(state, { ...action, cwd: '/old-worktree' }), state);
  state = reducer(state, action);
  assert.equal(state.chatMetadata.s2, undefined);
  assert.equal(reducer(state, action), state);
  state = reducer(state, { ...action, appSessionIds: ['s2'], cwd: '/worktree/two' });
  state = reducer(state, { ...action, pr: { ...pr, state: 'MERGED' } });
  assert.equal(state.chatMetadata.s2.pullRequests?.[0]?.state, 'MERGED');
  state = reducer(state, {
    ...action,
    pr: { ...pr, number: 43, url: 'https://github.com/team/repo/pull/43' },
  });
  assert.equal(state.chatMetadata.s1.pullRequests?.length, 2);
  assert.equal(chatMatchesPullRequest(state.chatMetadata.s1, '#42'), true);
  assert.equal(chatMatchesPullRequest(state.chatMetadata.s1, '420'), false);
  assert.equal(
    chatMatchesPullRequest(state.chatMetadata.s1, 'https://github.com/other/repo/pull/42'),
    false,
  );
});
