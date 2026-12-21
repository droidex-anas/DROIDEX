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

test('authoritative head-bound required checks never treat missing, empty, drifted, or unreadable checks as green', async () => {
  const prBase = {
    url,
    number: 1,
    headRefOid: 'aaaa1111',
    baseRefName: 'main',
  };

  const makeRunner = (opts: {
    graphqlHead?: string;
    commitOid?: string;
    refUpdateContexts?: string[] | null;
    rulesets?: unknown[] | Error;
    contexts?: Array<Record<string, unknown>>;
    graphqlError?: Error;
  }) => {
    return async (args: string[]) => {
      if (args[0] === 'api' && args[1] === 'graphql') {
        if (opts.graphqlError) throw opts.graphqlError;
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                headRefOid: opts.graphqlHead ?? prBase.headRefOid,
                baseRefName: prBase.baseRefName,
                baseRef:
                  opts.refUpdateContexts === null
                    ? null
                    : {
                        refUpdateRule:
                          opts.refUpdateContexts === undefined
                            ? null
                            : { requiredStatusCheckContexts: opts.refUpdateContexts },
                      },
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: opts.commitOid ?? prBase.headRefOid,
                        statusCheckRollup:
                          opts.contexts === undefined
                            ? null
                            : {
                                contexts: {
                                  nodes: opts.contexts,
                                  pageInfo: { hasNextPage: false, endCursor: null },
                                },
                              },
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      }
      if (args[0] === 'api' && args.some((a) => a.includes('/rules/branches/'))) {
        if (opts.rulesets instanceof Error) throw opts.rulesets;
        return JSON.stringify(opts.rulesets ?? []);
      }
      throw new Error(`unexpected args: ${args.join(' ')}`);
    };
  };

  // 1. Unreported required check from branch protection refUpdateRule -> pending + missing, NEVER green.
  const missingFromProtection = await readRequiredChecks(
    makeRunner({
      refUpdateContexts: ['build', 'security'],
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'build',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          isRequired: true,
        },
      ],
    }),
    '/repo',
    prBase,
  );
  assert.equal(missingFromProtection.status, 'pending');
  assert.equal(missingFromProtection.head, 'aaaa1111');
  assert.equal(missingFromProtection.passed, 1);
  assert.equal(missingFromProtection.pending, 1);
  assert.deepEqual(missingFromProtection.missing, ['security']);

  // 2. Unreported required check from repository rulesets -> pending + missing, NEVER green.
  const missingFromRuleset = await readRequiredChecks(
    makeRunner({
      refUpdateContexts: [],
      rulesets: [
        {
          type: 'required_status_checks',
          parameters: {
            required_status_checks: [{ context: 'lint' }, { context: 'e2e' }],
          },
        },
      ],
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'lint',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          isRequired: false,
        },
      ],
    }),
    '/repo',
    prBase,
  );
  assert.equal(missingFromRuleset.status, 'pending');
  assert.deepEqual(missingFromRuleset.missing, ['e2e']);

  // 3. Head drift between snapshot and GraphQL commit rollup -> unknown, NEVER green.
  const headDrifted = await readRequiredChecks(
    makeRunner({
      graphqlHead: 'bbbb2222',
      commitOid: 'bbbb2222',
      refUpdateContexts: ['build'],
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'build',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          isRequired: true,
        },
      ],
    }),
    '/repo',
    prBase,
  );
  assert.equal(headDrifted.status, 'unknown');
  assert.equal(headDrifted.head, 'aaaa1111');

  // 4. Empty rollup with zero required checks -> empty, NEVER green.
  const emptyRollup = await readRequiredChecks(
    makeRunner({
      refUpdateContexts: [],
      rulesets: [],
      contexts: [],
    }),
    '/repo',
    prBase,
  );
  assert.equal(emptyRollup.status, 'empty');

  // 5. Failed required check -> failed.
  const failedRequired = await readRequiredChecks(
    makeRunner({
      refUpdateContexts: ['unit'],
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'unit',
          status: 'COMPLETED',
          conclusion: 'FAILURE',
          isRequired: true,
        },
      ],
    }),
    '/repo',
    prBase,
  );
  assert.equal(failedRequired.status, 'failed');
  assert.deepEqual(failedRequired.failing, ['unit']);

  // 6. Ruleset or GraphQL read failure -> unknown, NEVER green.
  const rulesetError = await readRequiredChecks(
    makeRunner({
      refUpdateContexts: [],
      rulesets: Object.assign(new Error('forbidden'), { code: 1, stderr: 'HTTP 403' }),
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'build',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          isRequired: true,
        },
      ],
    }),
    '/repo',
    prBase,
  );
  assert.equal(rulesetError.status, 'unknown');

  const graphqlError = await readRequiredChecks(
    makeRunner({
      graphqlError: Object.assign(new Error('offline'), { code: 1, stderr: 'network timeout' }),
    }),
    '/repo',
    prBase,
  );
  assert.equal(graphqlError.status, 'unknown');

  // 7. All authoritative required checks pass for exact head -> passed.
  const green = await readRequiredChecks(
    makeRunner({
      refUpdateContexts: ['build'],
      rulesets: [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'docs' }] },
        },
      ],
      contexts: [
        {
          __typename: 'CheckRun',
          name: 'build',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          isRequired: true,
        },
        {
          __typename: 'CheckRun',
          name: 'docs',
          status: 'COMPLETED',
          conclusion: 'SKIPPED',
          isRequired: true,
        },
      ],
    }),
    '/repo',
    prBase,
  );
  assert.equal(green.status, 'passed');
  assert.equal(green.head, 'aaaa1111');
  assert.equal(green.passed, 2);
  assert.equal(green.total, 2);
});

test('canonicalPrRepo and canonicalRemoteRepo normalize HTTPS, SSH, and SCP git remotes', () => {
  const prRepo = canonicalPrRepo('https://github.com/Owner/Repo/pull/42?tab=checks#top');
  assert.equal(prRepo, 'github.com/owner/repo');
  assert.equal(canonicalRemoteRepo('git@github.com:Owner/Repo.git\n'), prRepo);
  assert.equal(canonicalRemoteRepo('https://github.com/Owner/Repo.git'), prRepo);
  assert.equal(canonicalRemoteRepo('ssh://git@github.com/Owner/Repo.git'), prRepo);
  assert.equal(canonicalRemoteRepo('https://github.com/other/repo.git'), 'github.com/other/repo');
});
