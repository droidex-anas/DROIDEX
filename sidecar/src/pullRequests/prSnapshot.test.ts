import assert from 'node:assert/strict';
import test from 'node:test';
import { attachFailureLogs, pollError, readPrSnapshot, type FailedCheck } from './prSnapshot.js';

const url = 'https://github.com/o/r/pull/1';
test('combines status contexts and runs, omitting outdated, resolved, author-only and status comments', async () => {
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
    comments: {
      nodes: [
        { ...comment, id: 'said' },
        {
          ...comment,
          id: 'board',
          body: '<!-- This is an auto-generated comment: summarize by coderabbit.ai -->\nReview limit reached',
        },
      ],
    },
    reviews: { nodes: [] },
    reviewThreads: {
      nodes: [thread, { ...thread, isResolved: true }, { ...thread, isOutdated: true }],
    },
  };
  const view = {
    number: 1,
    url: url + '/?tab=checks#top',
    state: 'OPEN',
    headRefOid: 'a',
    mergeable: 'UNKNOWN',
    isDraft: false,
    author: { login: 'user' },
    reviewDecision: null,
    statusCheckRollup: [
      { state: 'SUCCESS' },
      {
        workflowName: 'test',
        name: 'lint',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        startedAt: '2',
      },
      {
        workflowName: 'test',
        name: 'lint',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        startedAt: '1',
      },
      { status: 'IN_PROGRESS', conclusion: null },
      { context: 'ci', state: 'ERROR', targetUrl: 'https://ci.example' },
      {
        workflowName: 'ci',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        startedAt: '2',
      },
      {
        workflowName: 'test',
        name: 'lint',
        status: 'IN_PROGRESS',
        conclusion: null,
        startedAt: '1',
      },
    ],
  };
  const pr = await readPrSnapshot(async (args) => {
    if (args[0] === 'pr') return JSON.stringify(view);
    assert.equal(args[args.indexOf('--hostname') + 1], 'github.com');
    const page = args.includes('reviewThreads=older')
      ? pullRequest
      : {
          ...pullRequest,
          reviewThreads: { nodes: [], pageInfo: { hasPreviousPage: true, startCursor: 'older' } },
        };
    return JSON.stringify({ data: { repository: { pullRequest: page } } });
  }, url);
  assert.equal(pr.url, url);
  assert.deepEqual(pr.counts, { passed: 3, pending: 1, failed: 1, failing: ['ci'] });
  assert.deepEqual(pr.failures, [
    { name: 'ci', conclusion: 'ERROR', detailsUrl: 'https://ci.example' },
  ]);
  assert.deepEqual(
    pr.comments.map(({ id }) => id),
    ['said'],
  );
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
