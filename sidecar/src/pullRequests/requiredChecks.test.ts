import assert from 'node:assert/strict';
import test from 'node:test';
import type { GhRunner } from './prSnapshot.js';
import { readPrStatus, readRequiredChecks } from './requiredChecks.js';

const url = 'https://github.com/o/r/pull/1';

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
          isRequired: true,
        },
      ],
    }),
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
    prBase,
  );
  assert.equal(rulesetError.status, 'unknown');

  const graphqlError = await readRequiredChecks(
    makeRunner({
      graphqlError: Object.assign(new Error('offline'), { code: 1, stderr: 'network timeout' }),
    }),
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
    prBase,
  );
  assert.equal(green.status, 'passed');
  assert.equal(green.head, 'aaaa1111');
  assert.equal(green.passed, 2);
  assert.equal(green.total, 2);
});

test('required checks enforce paginated branch rules, integration_id, isRequired, and closed PRs', async () => {
  const prBase = {
    number: 42,
    url: 'https://github.com/o/r/pull/42',
    headRefOid: 'aaaa1111',
  };

  // 1a. Paginated /rules/branches/{branch}: page 1 has 100 unrelated rules, page 2 has required_status_checks.
  const page1Rules = Array.from({ length: 100 }, () => ({ type: 'deletion' }));
  const page2Rules = [
    {
      type: 'required_status_checks',
      parameters: {
        required_status_checks: [{ context: 'ci', integration_id: 15368 }],
      },
    },
  ];
  const makePaginatedRunner = (
    contexts: Record<string, unknown>[],
    options: {
      pages?: Record<number, unknown[]>;
      graphqlHead?: string;
      prState?: 'OPEN' | 'CLOSED' | 'MERGED';
      refUpdateContexts?: string[];
    } = {},
  ): GhRunner => {
    const pages = options.pages ?? { 1: page1Rules, 2: page2Rules };
    const graphqlHead = options.graphqlHead ?? 'aaaa1111';
    return async (args) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          number: 42,
          url: prBase.url,
          author: { login: 'me' },
          state: options.prState ?? 'OPEN',
          mergeable: 'MERGEABLE',
          isDraft: false,
          headRefOid: 'aaaa1111',
          headRefName: 'bot/ship',
          baseRefName: 'main',
          isCrossRepository: false,
          headRepository: { name: 'r' },
          headRepositoryOwner: { login: 'o' },
          reviewDecision: 'APPROVED',
          statusCheckRollup: [{ name: 'optional', status: 'COMPLETED', conclusion: 'SUCCESS' }],
        });
      }
      if (args[0] === 'api' && args.some((a) => a.includes('/rules/branches/'))) {
        const endpoint = args.find((a) => a.includes('/rules/branches/')) ?? '';
        const pageMatch = /[?&]page=(\d+)/.exec(endpoint);
        const page = pageMatch ? Number(pageMatch[1]) : 1;
        return JSON.stringify(pages[page] ?? []);
      }
      if (
        args[0] === 'api' &&
        args[1] === 'graphql' &&
        args.some((a) => a.includes('refUpdateRule'))
      ) {
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                headRefOid: graphqlHead,
                baseRefName: 'main',
                baseRef: {
                  refUpdateRule: {
                    requiredStatusCheckContexts: options.refUpdateContexts ?? [],
                  },
                },
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: graphqlHead,
                        statusCheckRollup: {
                          contexts: {
                            nodes: contexts,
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
      if (args[0] === 'api' && args[1] === 'graphql') {
        return JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                comments: { nodes: [] },
                reviews: { nodes: [] },
                reviewThreads: { nodes: [] },
              },
            },
          },
        });
      }
      const app = args.at(-1);
      if (app === 'apps/github-actions') return JSON.stringify({ id: 15368 });
      if (app === 'apps/other-app') return JSON.stringify({ id: 99999 });
      throw new Error(`unexpected gh call: ${args.join(' ')}`);
    };
  };

  // Same-name check from WRONG GitHub App (integration_id 99999 !== 15368) must NOT satisfy ruleset.
  const wrongApp = await readRequiredChecks(
    makePaginatedRunner([
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        isRequired: true,
        checkSuite: { app: { databaseId: 99999 } },
      },
    ]),
    prBase,
  );
  assert.equal(wrongApp.status, 'pending');
  assert.deepEqual(wrongApp.missing, ['ci']);

  // Same-name check with matching integration_id but isRequired: false must NOT satisfy ruleset.
  const notRequired = await readRequiredChecks(
    makePaginatedRunner([
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        isRequired: false,
        checkSuite: { app: { databaseId: 15368 } },
      },
    ]),
    prBase,
  );
  assert.equal(notRequired.status, 'pending');
  assert.deepEqual(notRequired.missing, ['ci']);

  // Matching integration_id AND isRequired: true on page 2 ruleset -> passed.
  const validApp = await readRequiredChecks(
    makePaginatedRunner([
      {
        __typename: 'CheckRun',
        name: 'ci',
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        isRequired: true,
        checkSuite: { app: { databaseId: 15368 } },
      },
    ]),
    prBase,
  );
  assert.equal(validApp.status, 'passed');
  assert.equal(validApp.passed, 1);
  assert.equal(validApp.total, 1);

  // A failed required commit status with the pinned name blocks even beside a passing pinned run.
  const pinnedRun = {
    __typename: 'CheckRun',
    name: 'ci',
    status: 'COMPLETED',
    conclusion: 'SUCCESS',
    isRequired: true,
    checkSuite: { app: { databaseId: 15368 } },
  };
  const failedStatus = { __typename: 'StatusContext', context: 'ci', isRequired: true };
  const maskedFailure = await readRequiredChecks(
    makePaginatedRunner([pinnedRun, { ...failedStatus, state: 'FAILURE' }]),
    prBase,
  );
  assert.equal(maskedFailure.status, 'failed');
  assert.deepEqual(maskedFailure.failing, ['ci']);

  // A passing commit status satisfies the pinned rule only when the pinned app's own bot set it.
  const readStatus = (creator: Record<string, unknown> | null, state = 'SUCCESS') =>
    readRequiredChecks(
      makePaginatedRunner([
        { __typename: 'StatusContext', context: 'ci', isRequired: true, state, creator },
      ]),
      prBase,
    );
  const pinnedBot = { __typename: 'Bot', login: 'github-actions' };
  assert.equal((await readStatus(pinnedBot)).status, 'passed');
  assert.equal((await readStatus(pinnedBot, 'PENDING')).status, 'pending');
  for (const creator of [
    { __typename: 'Bot', login: 'other-app' },
    { __typename: 'Bot', login: 'unreadable-app' },
    { __typename: 'User', login: 'github-actions' },
    null,
  ]) {
    const unproven = await readStatus(creator);
    assert.equal(unproven.status, 'unknown');
    assert.match(unproven.note ?? '', /GitHub App its rule names: ci$/);
  }

  // Branch rules overflowing pagination limit (>20 full pages) fail closed to unknown.
  const overflowPages = Object.fromEntries(
    Array.from({ length: 21 }, (_, idx) => [idx + 1, page1Rules]),
  );
  const overflowed = await readRequiredChecks(
    makePaginatedRunner([], { pages: overflowPages }),
    prBase,
  );
  assert.equal(overflowed.status, 'unknown');

  // Closed PRs still run readRequiredChecks and never report false green from optional rollup checks.
  const closedStatus = await readPrStatus(
    makePaginatedRunner(
      [
        {
          __typename: 'CheckRun',
          name: 'optional',
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          isRequired: false,
        },
      ],
      { prState: 'CLOSED', pages: { 1: [] }, refUpdateContexts: ['build'] },
    ),
    prBase.url,
  );
  assert.equal(closedStatus.snapshot.state, 'CLOSED');
  assert.equal(closedStatus.requiredChecks.status, 'pending');
  assert.deepEqual(closedStatus.requiredChecks.missing, ['build']);
});
