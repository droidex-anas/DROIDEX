import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { ghPullRequests, readPullRequest } from './pullRequests.js';

const URL = 'https://github.com/o/r/pull/1';

const details = { number: 1, url: URL, isDraft: false, mergeable: 'UNKNOWN' };
const view = (checks: unknown[], reviewDecision: string | null = null, state = 'OPEN') =>
  JSON.stringify({ ...details, state, reviewDecision, statusCheckRollup: checks });
const run = (status: string, conclusion: string | null = null) => ({
  name: 'build',
  status,
  conclusion,
});

test('checks are pending until every one finished, and neutral or skipped ones count as passed', () => {
  const checks = (rollup: unknown[]) => {
    const reading = readPullRequest(view(rollup));
    assert.equal(reading.status, 'ok');
    return reading.status === 'ok' ? reading.checks : undefined;
  };
  assert.equal(checks([]), 'passed');
  assert.equal(
    checks([run('COMPLETED', 'SUCCESS'), run('COMPLETED', 'SKIPPED'), run('COMPLETED', 'NEUTRAL')]),
    'passed',
  );
  assert.equal(checks([run('COMPLETED', 'SUCCESS'), run('IN_PROGRESS')]), 'pending');
  assert.equal(checks([{ context: 'ci', state: 'PENDING' }]), 'pending');
  // One failure is enough to wake the lead; the others need not have finished.
  assert.equal(
    checks([{ ...run('IN_PROGRESS'), name: 'lint' }, run('COMPLETED', 'FAILURE')]),
    'failed',
  );
  assert.equal(checks([{ context: 'ci', state: 'ERROR' }]), 'failed');
  assert.equal(checks([run('COMPLETED', 'TIMED_OUT')]), 'failed');
  // GitHub may send a check with no name.
  assert.equal(checks([{ state: 'PENDING' }]), 'pending');
  assert.equal(checks([{ state: 'ERROR' }]), 'failed');
});

async function fakeGh(t: TestContext, script: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'droidex-gh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'gh');
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
  return path;
}

test('Enterprise PR status survives unavailable conversation details', async (t) => {
  const url = 'https://github.example.com/o/r/pull/1';
  const json = view([run('COMPLETED', 'FAILURE')], 'APPROVED').replace(URL, url);
  const gh = await fakeGh(t, `echo '${json}'`);
  assert.deepEqual(await ghPullRequests(gh).view(url, tmpdir(), true), readPullRequest(json));
});

test('detailed PR status includes failed logs, conversation and unresolved threads', async (t) => {
  const pr = {
    ...details,
    state: 'OPEN',
    reviewDecision: 'CHANGES_REQUESTED',
    headRefOid: 'a',
    author: { login: 'owner' },
    statusCheckRollup: [
      { ...run('COMPLETED', 'FAILURE'), detailsUrl: 'https://github.com/o/r/actions/runs/7' },
    ],
  };
  const comment = {
    id: 'c',
    body: 'fix',
    author: { login: 'bot', __typename: 'Bot' },
    authorAssociation: 'NONE',
    updatedAt: 'today',
  };
  const thread = {
    id: 't',
    isOutdated: false,
    isResolved: false,
    path: 'file',
    line: 3,
    comments: { nodes: [comment] },
  };
  const pullRequest = {
    comments: { nodes: [comment] },
    reviews: { nodes: [{ ...comment, state: 'COMMENTED' }] },
    reviewThreads: { nodes: [thread, { ...thread, id: 'resolved', isResolved: true }] },
  };
  const gh = await fakeGh(
    t,
    `case "$1" in
    pr) echo '${JSON.stringify(pr)}';;
    api) echo '${JSON.stringify({ data: { repository: { pullRequest } } })}';;
    run) echo 'compile failed';;
    esac`,
  );
  const result = await ghPullRequests(gh).view(URL, tmpdir(), true);
  assert.ok('failures' in result);
  assert.equal(result.failures[0].log, 'compile failed');
  assert.equal(result.review, 'CHANGES_REQUESTED');
  assert.equal(result.comments[0].body, 'fix');
  assert.equal(result.reviews[0].state, 'COMMENTED');
  assert.deepEqual(
    result.threads.map((thread) => thread.threadId),
    ['t'],
  );
});

test('any other gh failure is thrown, not mistaken for a pull request state', async (t) => {
  const broken = await fakeGh(t, 'echo "HTTP 502" >&2\nexit 1');
  await assert.rejects(ghPullRequests(broken).view(URL));
});
