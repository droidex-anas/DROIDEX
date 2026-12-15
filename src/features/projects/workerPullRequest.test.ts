import test from 'node:test';
import assert from 'node:assert/strict';
import type { PrAutoFixWatch } from '@droidex/protocol';
import type { ChatPullRequest } from '../../lib/chatMetadata';
import { workerPullRequest } from './workerPullRequest';

const URL7 = 'https://github.com/o/r/pull/7';
const link = (url: string, state: string): ChatPullRequest => ({
  url,
  number: Number(url.split('/').at(-1)),
  title: 'Parser',
  state,
  isDraft: false,
  headRefName: 'parser',
});
const watch = (prState: PrAutoFixWatch['prState']): PrAutoFixWatch => ({
  appSessionId: 'w2',
  repoCwd: '/repo',
  prUrl: URL7,
  prNumber: 7,
  enabled: false,
  status: 'stopped',
  maxWakes: 10,
  wakesUsed: 0,
  prState,
});

test("a worker's reported PR can be watched until a watch reads it closed or merged", () => {
  const unread = workerPullRequest(URL7, undefined, undefined);
  assert.deepEqual([unread?.pr.state, unread?.watchable], [undefined, true]);
  assert.equal(workerPullRequest(URL7, undefined, watch('OPEN'))?.watchable, true);
  for (const state of ['CLOSED', 'MERGED'] as const) {
    const shown = workerPullRequest(URL7, undefined, watch(state));
    assert.equal(shown?.watchable, false);
    assert.equal(shown?.pr.url, URL7);
  }
  const merged = { pullRequests: [link(URL7, 'MERGED')] };
  assert.equal(workerPullRequest(URL7, merged, undefined)?.watchable, false);
});

test("a PR's owner casing does not hide its chat link or its watch's state", () => {
  const reported = 'https://github.com/Org/Repo/pull/7';
  const lower = { ...watch('MERGED'), prUrl: 'https://github.com/org/repo/pull/7' };
  assert.equal(workerPullRequest(reported, undefined, lower)?.watchable, false);
  const metadata = { pullRequests: [link('https://github.com/org/repo/pull/7', 'CLOSED')] };
  const shown = workerPullRequest(reported, metadata, undefined);
  assert.equal(shown?.pr.state, 'CLOSED');
  assert.equal(shown?.watchable, false);
});

test('a stopped watch that last read the PR open does not reopen a merged chat link', () => {
  const merged = { pullRequests: [link(URL7, 'MERGED')] };
  const shown = workerPullRequest(URL7, merged, watch('OPEN'));
  assert.equal(shown?.pr.state, 'MERGED');
  assert.equal(shown?.watchable, false);
});

test('a watch that just read the PR closed or merged outranks an older open chat link', () => {
  for (const state of ['CLOSED', 'MERGED'] as const) {
    const read = { ...watch(state), lastCheckedAt: 200 };
    for (const known of [link(URL7, 'OPEN'), { ...link(URL7, 'OPEN'), observedAt: 100 }]) {
      const shown = workerPullRequest(URL7, { pullRequests: [known] }, read);
      assert.equal(shown?.pr.state, state);
      assert.equal(shown?.watchable, false);
    }
  }
});

test("a failed watch poll's stale open read never outranks the chat link", () => {
  const failed = {
    ...watch('OPEN'),
    enabled: true,
    status: 'error' as const,
    lastError: 'gh failed',
    lastCheckedAt: 400,
  };
  for (const state of ['CLOSED', 'MERGED']) {
    for (const known of [link(URL7, state), { ...link(URL7, state), observedAt: 300 }]) {
      const shown = workerPullRequest(URL7, { pullRequests: [known] }, failed);
      assert.equal(shown?.pr.state, state);
      assert.equal(shown?.watchable, false);
    }
  }
});

test('a stopped watch that last read the PR open never reopens a closed chat link', () => {
  // Stopping a failed watch clears its error but keeps its last check time.
  const stopped = { ...watch('OPEN'), lastCheckedAt: 400 };
  const closed = { pullRequests: [{ ...link(URL7, 'CLOSED'), observedAt: 300 }] };
  const shown = workerPullRequest(URL7, closed, stopped);
  assert.equal(shown?.pr.state, 'CLOSED');
  assert.equal(shown?.watchable, false);
});

test('a merged read stands, however old: GitHub never reopens a merged PR', () => {
  const stale = { pullRequests: [{ ...link(URL7, 'OPEN'), observedAt: 300 }] };
  const merged = workerPullRequest(URL7, stale, { ...watch('MERGED'), lastCheckedAt: 200 });
  assert.equal(merged?.pr.state, 'MERGED');
  assert.equal(merged?.watchable, false);
});

test("a reopened PR's newer chat link outranks a stopped watch that read it closed", () => {
  const reopened = { pullRequests: [{ ...link(URL7, 'OPEN'), observedAt: 300 }] };
  const shown = workerPullRequest(URL7, reopened, { ...watch('CLOSED'), lastCheckedAt: 200 });
  assert.equal(shown?.pr.state, 'OPEN');
  assert.equal(shown?.watchable, true);
});

test('a PR merged after its watch stopped reads merged from its newer chat link', () => {
  const merged = { pullRequests: [{ ...link(URL7, 'MERGED'), observedAt: 300 }] };
  const shown = workerPullRequest(URL7, merged, { ...watch('OPEN'), lastCheckedAt: 200 });
  assert.equal(shown?.pr.state, 'MERGED');
  assert.equal(shown?.watchable, false);
});

test('a running watch shows its PR before the worker or its chat names one', () => {
  const running = { ...watch('OPEN'), enabled: true, status: 'watching' as const };
  const shown = workerPullRequest(undefined, undefined, running);
  assert.equal(shown?.pr.url, URL7);
  assert.equal(shown?.pr.number, 7);
  assert.equal(shown?.watchable, true);
  assert.equal(workerPullRequest(undefined, undefined, watch('OPEN')), undefined);
});

test("a worker that reported no PR shows its chat's open one", () => {
  const metadata = {
    pullRequests: [link('https://github.com/o/r/pull/6', 'CLOSED'), link(URL7, 'OPEN')],
  };
  const shown = workerPullRequest(undefined, metadata, undefined);
  assert.equal(shown?.pr.url, URL7);
  assert.equal(shown?.watchable, true);
  assert.equal(workerPullRequest(undefined, undefined, undefined), undefined);
});
