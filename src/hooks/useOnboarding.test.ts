import test from 'node:test';
import assert from 'node:assert/strict';
import {
  onboardingStateRevision,
  publishOnboardingState,
  resolveOnboardingRead,
} from './useOnboarding';

test('a stale onboarding read cannot overwrite a newer preference publication', () => {
  const readStartedAt = onboardingStateRevision();
  publishOnboardingState({ completed: true, version: 1, appAutoUpdate: false });

  assert.deepEqual(
    resolveOnboardingRead(readStartedAt, {
      completed: true,
      version: 1,
      appAutoUpdate: true,
    }),
    { completed: true, version: 1, appAutoUpdate: false },
  );
});
