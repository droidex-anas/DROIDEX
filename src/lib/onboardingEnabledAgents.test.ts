import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderKind } from '@droidex/protocol';
import { noteOnboardingState, onboardingEnabledAgents } from './onboarding';

test('setup choices persisted with retired harnesses are filtered to known kinds', () => {
  noteOnboardingState({
    completed: true,
    version: 1,
    enabledAgents: ['pi', 'grok', 'amp'] as ProviderKind[],
  });
  assert.deepEqual(onboardingEnabledAgents(), ['grok']);
});

test('choices left empty by retirement fall back to unfiltered', () => {
  noteOnboardingState({
    completed: true,
    version: 1,
    enabledAgents: ['pi', 'amp'] as ProviderKind[],
  });
  assert.equal(onboardingEnabledAgents(), undefined);
});

test('a profile without persisted agent choices stays unfiltered', () => {
  noteOnboardingState({ completed: true, version: 1 });
  assert.equal(onboardingEnabledAgents(), undefined);
});
