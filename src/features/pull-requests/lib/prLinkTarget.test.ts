import assert from 'node:assert/strict';
import test from 'node:test';

import { resolvePullRequestPaneTarget } from './prLinkTarget';

test('resolvePullRequestPaneTarget matches the link against the chat repository', () => {
  for (const remote of [
    'git@github.com:owner/repo.git',
    'git@github.com:owner/repo',
    'https://github.com/owner/repo.git',
    'https://github.com/owner/repo',
    'ssh://git@github.com/owner/repo.git',
  ]) {
    assert.deepEqual(
      resolvePullRequestPaneTarget(
        'https://github.com/owner/repo/pull/42',
        '/workspace/app',
        remote,
      ),
      { cwd: '/workspace/app', number: 42 },
      remote,
    );
  }
  // A pull request of another repository cannot open in this checkout's pane.
  assert.equal(
    resolvePullRequestPaneTarget(
      'https://github.com/other/repo/pull/42',
      '/workspace/app',
      'git@github.com:owner/repo.git',
    ),
    null,
  );
  // Without a loaded remote there is nothing to match against.
  assert.equal(
    resolvePullRequestPaneTarget('https://github.com/owner/repo/pull/42', '/workspace/app', null),
    null,
  );
  assert.equal(
    resolvePullRequestPaneTarget(
      'https://github.com/owner/repo/pull/42',
      null,
      'git@github.com:owner/repo.git',
    ),
    null,
  );
});
