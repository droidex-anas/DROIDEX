const test = require('node:test');
const assert = require('node:assert/strict');
const { prComments } = require('./githubPrConversation.cjs');

const ghResult = (overrides = {}) => ({
  code: 0,
  stdout: '',
  stderr: '',
  spawnFailed: false,
  ...overrides,
});

const ghFailure = (stderr) => ghResult({ code: 1, stderr });

const threadsPayload = (reviewThreads) => ({
  data: { repository: { pullRequest: { reviewThreads } } },
});

/**
 * A gh runner answering the three PR conversation sources: `gh pr view`, the
 * review thread GraphQL query, and the inline comment REST pages. Each source is
 * a JSON value, raw stdout text, or a gh result.
 */
function ghSources({
  conversation = { comments: [], reviews: [] },
  threads = threadsPayload({ nodes: [] }),
  inline = [],
}) {
  const answer = (source) => {
    if (source && typeof source === 'object' && 'spawnFailed' in source) return source;
    return ghResult({ stdout: typeof source === 'string' ? source : JSON.stringify(source) });
  };
  return async (_dir, args) => {
    if (args[0] === 'pr') return answer(conversation);
    return answer(args[1] === 'graphql' ? threads : inline);
  };
}

const inlineRows = (ids) => [
  ids.map((id) => ({ id, user: { login: 'reviewer' }, body: `comment ${id}` })),
];

test('a failed or malformed comment source is reported while the other source is kept', async () => {
  const conversation = {
    comments: [{ databaseId: 10, author: { login: 'author' }, body: 'comment 10' }],
    reviews: [],
  };
  const cases = [
    {
      label: 'inline pagination fails',
      sources: { conversation, inline: ghFailure('REST rate limited') },
      message: /REST rate limited/,
      bodies: ['comment 10'],
    },
    {
      label: 'conversation lookup fails',
      sources: { conversation: ghFailure('GraphQL unavailable'), inline: inlineRows([30]) },
      message: /GraphQL unavailable/,
      bodies: ['comment 30'],
    },
    {
      label: 'conversation payload is malformed',
      sources: { conversation: '{', inline: inlineRows([30]) },
      message: /Invalid PR conversation payload/,
      bodies: ['comment 30'],
    },
    {
      label: 'thread status lookup fails',
      sources: {
        conversation,
        threads: ghFailure('threads rate limited'),
        inline: inlineRows([30]),
      },
      message: /threads rate limited/,
      bodies: ['comment 10', 'comment 30'],
    },
  ];
  for (const { label, sources, message, bodies } of cases) {
    const result = await prComments('/repo', { prNumber: 79 }, ghSources(sources));
    assert.equal(result.ok, true, label);
    assert.equal(result.partial, true, label);
    assert.match(result.message, message, label);
    assert.deepEqual(
      result.comments.map((comment) => comment.body),
      bodies,
      label,
    );
  }
});

test('PR comments fail only when no comment source is usable', async () => {
  const bothFailed = await prComments('/repo', { prNumber: 79 }, async (_dir, args) =>
    ghFailure(`${args[0]} failed`),
  );
  assert.equal(bothFailed.ok, false);
  assert.equal(bothFailed.reason, 'gh_error');
  assert.deepEqual(bothFailed.comments, []);
  assert.match(bothFailed.message, /pr failed/);
  assert.match(bothFailed.message, /api failed/);

  const bothMalformed = await prComments(
    '/repo',
    { prNumber: 79 },
    ghSources({ conversation: '{', inline: '{}' }),
  );
  assert.equal(bothMalformed.ok, false);
  assert.equal(bothMalformed.reason, 'gh_error');
  assert.match(bothMalformed.message, /Invalid PR conversation payload/);
  assert.match(bothMalformed.message, /Invalid inline review comments payload/);
  assert.deepEqual(bothMalformed.comments, []);
});
