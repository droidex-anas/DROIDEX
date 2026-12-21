import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachFailureLogs,
  canonicalPrRepo,
  canonicalRemoteRepo,
  pollError,
  readPrSnapshot,
  readRequiredChecks,
  type FailedCheck,
} from './prSnapshot.js';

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
  }, '/repo');
  assert.equal(pr.url, url);
  assert.deepEqual(pr.counts, { passed: 3, pending: 1, failed: 1, failing: ['ci'] });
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

test('empty rollup, pending/missing required checks, and failed reads are never green', async () => {
  const emptyCounts = { passed: 0, pending: 0, failed: 0, failing: [] };
  const passCounts = { passed: 2, pending: 0, failed: 0, failing: [] };

  const noRequiredEmpty = await readRequiredChecks(
    async () => {
      throw Object.assign(new Error('no required'), {
        code: 1,
        stderr: 'no required checks reported on the branch',
      });
    },
    '/repo',
    url,
    emptyCounts,
  );
  assert.equal(noRequiredEmpty.status, 'empty');

  const noChecks = await readRequiredChecks(
    async () => {
      throw Object.assign(new Error('none'), {
        code: 1,
        stderr: 'no checks reported on the branch',
      });
    },
    '/repo',
    url,
    passCounts,
  );
  assert.equal(noChecks.status, 'empty');

  const pendingRequired = await readRequiredChecks(
    async () => {
      throw Object.assign(new Error('pending'), {
        code: 8,
        stdout: JSON.stringify([
          { name: 'build', state: 'SUCCESS', bucket: 'pass' },
          { name: 'e2e', state: 'PENDING', bucket: 'pending' },
          { name: 'security', state: 'EXPECTED', bucket: 'pending' },
        ]),
      });
    },
    '/repo',
    url,
    passCounts,
  );
  assert.equal(pendingRequired.status, 'pending');
  assert.equal(pendingRequired.pending, 2);
  assert.deepEqual(pendingRequired.missing, ['security']);

  const failedRequired = await readRequiredChecks(
    async () => {
      throw Object.assign(new Error('failed'), {
        code: 1,
        stdout: JSON.stringify([{ name: 'unit', state: 'FAILURE', bucket: 'fail' }]),
      });
    },
    '/repo',
    url,
    passCounts,
  );
  assert.equal(failedRequired.status, 'failed');
  assert.deepEqual(failedRequired.failing, ['unit']);

  const readFailed = await readRequiredChecks(
    async () => {
      throw Object.assign(new Error('offline'), { code: 1, stderr: 'network timeout' });
    },
    '/repo',
    url,
    passCounts,
  );
  assert.equal(readFailed.status, 'unknown');

  const emptyArray = await readRequiredChecks(async () => '[]', '/repo', url, emptyCounts);
  assert.equal(emptyArray.status, 'empty');

  const green = await readRequiredChecks(
    async () =>
      JSON.stringify([
        { name: 'build', state: 'SUCCESS', bucket: 'pass' },
        { name: 'docs', state: 'SKIPPED', bucket: 'skipping' },
      ]),
    '/repo',
    url,
    emptyCounts,
  );
  assert.equal(green.status, 'passed');
  assert.equal(green.passed, 2);
});

test('canonicalPrRepo and canonicalRemoteRepo normalize HTTPS, SSH, and SCP git remotes', () => {
  const prRepo = canonicalPrRepo('https://github.com/Owner/Repo/pull/42?tab=checks#top');
  assert.equal(prRepo, 'github.com/owner/repo');
  assert.equal(canonicalRemoteRepo('git@github.com:Owner/Repo.git\n'), prRepo);
  assert.equal(canonicalRemoteRepo('https://github.com/Owner/Repo.git'), prRepo);
  assert.equal(canonicalRemoteRepo('ssh://git@github.com/Owner/Repo.git'), prRepo);
  assert.equal(canonicalRemoteRepo('https://github.com/other/repo.git'), 'github.com/other/repo');
});
