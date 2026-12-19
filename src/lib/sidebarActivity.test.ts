import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionAttentionKind } from './sessionAttention';
import type { ChatMetadata } from './chatMetadata';
import {
  activitySection,
  canSettleSession,
  pruneReopenedSessions,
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
  });
  const reloaded = loadSidebarActivity(storage);
  assert.equal(reloaded.view, 'activity');
  assert.equal(reloaded.order, 'title');
  assert.equal(reloaded.limit, 10);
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

test('a chat reopened after its pull requests closed stays open until a linked PR opens again', () => {
  const signals = { attention: null, unread: false, prDone: true };
  assert.equal(sessionActivityStatus(session, signals), 'settled');
  assert.equal(sessionActivityStatus(session, { ...signals, reopened: true }), 'ready');

  const pr = {
    number: 1,
    url: 'https://github.com/o/r/pull/1',
    title: 'Fix',
    isDraft: false,
    headRefName: null,
  };
  const merged: ChatMetadata = { pullRequests: [{ ...pr, state: 'MERGED' }] };
  const reopened = ['merged', 'reopened-pr', 'archived', 'unknown'];
  const kept = pruneReopenedSessions(reopened, {
    merged,
    'reopened-pr': { pullRequests: [{ ...pr, state: 'OPEN' }] },
    archived: { ...merged, archivedAt: 10 },
  });
  assert.deepEqual(kept, ['merged']);
  assert.equal(pruneReopenedSessions(kept, { merged }), kept);

  const saved = { view: 'activity', settled: {}, order: 'recent', filter: 'all', limit: 5 };
  const storage = { getItem: () => JSON.stringify(saved) };
  assert.deepEqual(loadSidebarActivity(storage).reopened, []);
});

test('name ordering uses displayed titles and a stable identity tie-break', () => {
  const a = { ...session, appSessionId: 'a', title: 'Zebra' };
  const b = { ...session, appSessionId: 'b', title: 'Original' };
  const metadata = { a: { displayTitle: 'Alpha' }, b: { displayTitle: 'Alpha' } };
  assert.deepEqual(
    [b, a]
      .sort((left, right) => compareSidebarSessions(left, right, 'title', metadata))
      .map((row) => row.appSessionId),
    ['a', 'b'],
  );
});

test('held reports put a chat in Needs you until the user messages it, settled or not', () => {
  const held = { ...session, reportsHeld: true as const };
  const signals = { attention: null, unread: false, settledAt: held.updatedAt };
  assert.equal(sessionActivityStatus(held, signals), 'reports');
  assert.equal(sessionActivityStatus({ ...held, streaming: true }, signals), 'working');
  assert.equal(activitySection('reports'), 'attention');
  assert.equal(canSettleSession('reports'), false);
});

test('a failure needs the user, and an interruption is only recent', () => {
  const failed = { ...session, phase: 'failed' as const, interruptReason: 'Crashed' };
  const status = sessionActivityStatus(failed, { attention: null, unread: false });
  assert.equal(status, 'failed');
  assert.equal(activitySection(status), 'attention');
  const interrupted = { ...session, interruptReason: 'Stopped' };
  const stopped = sessionActivityStatus(interrupted, { attention: null, unread: true });
  assert.equal(activitySection(stopped), 'ready');
  assert.equal(activitySection('review'), 'review');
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
  assert.deepEqual(loaded.settled, { kept: 5 });
});

test('settlement excludes work awaiting a response', () => {
  for (const status of ['working', 'approval', 'input'] as const)
    assert.equal(canSettleSession(status), false);
  for (const status of ['ready', 'review', 'failed', 'settled'] as const)
    assert.equal(canSettleSession(status), true);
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
