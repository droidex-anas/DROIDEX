import assert from 'node:assert/strict';
import test from 'node:test';

import type { GithubAvailability } from '../types/vcs.js';
import { githubSetupReducer, initialGithubSetupState } from './useGithubSetup.js';

const ready: GithubAvailability = {
  installed: true,
  authenticated: true,
  installMethod: null,
};

test('stale probe and action results cannot update the current repository', () => {
  const current = { ...initialGithubSetupState, requestId: 8 };

  assert.equal(
    githubSetupReducer(current, {
      type: 'probe-finished',
      requestId: 7,
      availability: ready,
    }),
    current,
  );
  assert.equal(
    githubSetupReducer(current, {
      type: 'action-failed',
      requestId: 7,
      message: 'stale failure',
    }),
    current,
  );
});
