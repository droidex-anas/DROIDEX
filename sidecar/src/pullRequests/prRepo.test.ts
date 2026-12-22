import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalPrRepo, canonicalRemoteRepo } from './prRepo.js';

test('canonicalPrRepo and canonicalRemoteRepo normalize HTTPS, SSH, and SCP git remotes', () => {
  const prRepo = canonicalPrRepo('https://github.com/Owner/Repo/pull/42?tab=checks#top');
  assert.equal(prRepo, 'github.com/owner/repo');
  assert.equal(canonicalRemoteRepo('git@github.com:Owner/Repo.git\n'), prRepo);
  assert.equal(canonicalRemoteRepo('https://github.com/Owner/Repo.git'), prRepo);
  assert.equal(canonicalRemoteRepo('ssh://git@github.com/Owner/Repo.git'), prRepo);
  assert.equal(canonicalRemoteRepo('https://github.com/other/repo.git'), 'github.com/other/repo');
});
