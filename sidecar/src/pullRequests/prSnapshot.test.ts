import assert from 'node:assert/strict';
import test from 'node:test';
import { attachFailureLogs, pollError, readPrSnapshot, type FailedCheck } from './prSnapshot.js';

const url = 'https://github.com/o/r/pull/1';
test('combines status contexts and runs, omitting outdated, resolved and author-only feedback', async () => {
  const comment = { id: 'c', author: { login: 'bot' }, updatedAt: 'now', body: 'fix' };
  const thread = {
    id: 't',
    isResolved: false,
    isOutdated: false,
    path: 'source.ts',
    line: 10,
    comments: { nodes: [comment, { ...comment, id: 'own', author: { login: 'USER' } }] },
  };
  const pullRequest = {
    comments: { nodes: [] },
    reviews: { nodes: [] },
    reviewThreads: {
      nodes: [thread, { ...thread, isResolved: true }, { ...thread, isOutdated: true }],
    },
  };
  const view = {
    number: 1,
    url,
    state: 'OPEN',
    headRefOid: 'a',
    mergeable: 'UNKNOWN',
    isDraft: false,
    author: { login: 'user' },
    reviewDecision: null,
    statusCheckRollup: [
      { state: 'SUCCESS' },
      { status: 'IN_PROGRESS', conclusion: null },
      { context: 'ci', state: 'ERROR', targetUrl: 'https://ci.example' },
    ],
  };
  const pr = await readPrSnapshot(
    async (args) =>
      JSON.stringify(args[0] === 'pr' ? view : { data: { repository: { pullRequest } } }),
    '/repo',
  );
  assert.deepEqual(pr.counts, { passed: 1, pending: 1, failed: 1, failing: ['ci'] });
  assert.deepEqual(pr.failures, [
    { name: 'ci', conclusion: 'ERROR', detailsUrl: 'https://ci.example' },
  ]);
  assert.deepEqual(pr.threads, [
    {
      threadId: 't',
      commentId: 'c',
      path: 'source.ts',
      line: 10,
      author: 'bot',
      updatedAt: 'now',
      body: 'fix',
    },
  ]);
});
test('Actions logs are optional and bounded in bytes across runs', async () => {
  const checks: FailedCheck[] = [1, 2, 3].map((id) => ({
    name: 'ci',
    conclusion: 'FAILURE',
    detailsUrl: `https://github.com/o/r/actions/runs/${id}/job/2`,
  }));
  await attachFailureLogs(
    async (args) => {
      if (args[2] === '1') throw new Error('expired');
      return args[2] === '2' ? 'error' : '界'.repeat(5000) + 'last line';
    },
    '/repo',
    url,
    checks,
  );
  assert.equal(checks[0].log, undefined);
  assert.equal(checks[1].log, 'error');
  assert.ok(checks[2].log?.endsWith('last line'));
  assert.ok(Buffer.byteLength(checks.map((c) => c.log).join('')) <= 4096);
});
test('transient and rate limit errors are quiet and do not expose stderr', () => {
  assert.match(
    pollError(Object.assign(new Error(), { stderr: 'API rate limit exceeded' })),
    /rate limit/,
  );
  assert.match(pollError(new Error('offline')), /Retrying/);
});
