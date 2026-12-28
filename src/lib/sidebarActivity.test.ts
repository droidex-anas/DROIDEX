import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionAttentionKind } from './sessionAttention';
import {
  pruneSettledSessions,
  DEFAULT_SIDEBAR_PREFERENCES,
  loadSidebarActivity,
  saveSidebarActivity,
  sessionActivityStatus,
  compareSidebarSessions,
} from './sidebarActivity';
import { sessionSummary } from '../test/sessionSummary';

const session = sessionSummary('older-chat', {
  title: 'Review sidebar',
  cwd: '/workspace',
  autonomy: 'off',
  phase: 'running',
  streaming: false,
  updatedAt: 100,
});

test('settling survives reload, while new activity and requests return the task to attention', () => {
  const stored = new Map<string, string>();
  const storage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      stored.set(key, value);
    },
  };
  saveSidebarActivity(storage, {
    ...DEFAULT_SIDEBAR_PREFERENCES,
    view: 'activity',
    order: 'title',
    limit: 10,
    settled: { [session.appSessionId]: session.updatedAt },
    unfolded: ['starter'],
    takenOut: ['started'],
  });
  const reloaded = loadSidebarActivity(storage);
  assert.equal(reloaded.view, 'activity');
  assert.equal(reloaded.order, 'title');
  assert.equal(reloaded.limit, 10);
  assert.deepEqual([reloaded.unfolded, reloaded.takenOut], [['starter'], ['started']]);
  const options: { attention: SessionAttentionKind | null; unread: boolean; settledAt?: number } = {
    attention: null,
    unread: false,
    settledAt: reloaded.settled[session.appSessionId],
  };
  assert.equal(sessionActivityStatus(session, options), 'settled');
  assert.equal(sessionActivityStatus({ ...session, streaming: true }, options), 'working');
  assert.equal(sessionActivityStatus(session, { ...options, attention: 'approval' }), 'approval');
  assert.equal(sessionActivityStatus(session, { ...options, attention: 'question' }), 'input');
  assert.equal(
    sessionActivityStatus({ ...session, updatedAt: 101 }, { ...options, unread: true }),
    'review',
  );
  assert.equal(sessionActivityStatus(session, { ...options, settledAt: undefined }), 'ready');
  const newer = { ...session, appSessionId: 'newer-chat', updatedAt: 200 };
  assert.deepEqual(
    [session, newer]
      .sort((a, b) => compareSidebarSessions(a, b, 'recent'))
      .map((row) => row.appSessionId),
    ['newer-chat', 'older-chat'],
  );
});

test('the retired "To ship" filter loads as no filter and keeps settle markers', () => {
  const saved = {
    view: 'workspaces',
    settled: { kept: 5 },
    order: 'recent',
    filter: 'ship',
    limit: 5,
  };
  const loaded = loadSidebarActivity({ getItem: () => JSON.stringify(saved) });
  assert.equal(loaded.filter, 'all');
  assert.deepEqual([loaded.unfolded, loaded.takenOut], [[], []]);
  assert.deepEqual(loaded.settled, { kept: 5 });
});

test('settled markers prune hidden and superseded sessions, preserve unloaded history, and stay bounded', () => {
  const settled = { unloaded: 5, archived: 5, deleted: 5, changed: 5, current: 100 };
  const result = pruneSettledSessions(
    settled,
    { changed: session, current: session },
    { archived: { archivedAt: 10 }, deleted: { deletedAt: 10 } },
  );
  assert.deepEqual(result, { current: 100, unloaded: 5 });
  assert.equal(pruneSettledSessions(result, {}, {}), result);
  const many = Object.fromEntries(Array.from({ length: 1002 }, (_, i) => [String(i), i]));
  const bounded = pruneSettledSessions(many, {}, {});
  assert.equal(Object.keys(bounded).length, 1000);
  assert.equal(bounded['0'], undefined);
  assert.equal(bounded['1001'], 1001);
});
