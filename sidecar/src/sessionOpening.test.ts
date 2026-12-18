import assert from 'node:assert/strict';
import test from 'node:test';

import type { SessionInitResult } from './DroidRuntime.js';
import type { SessionSummary } from '@droidex/protocol';
import { buildResumedProviderSummary, buildResumedSession } from './sessionOpening.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

function storedChat(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return sessionSummary({
    appSessionId: 'chat-app',
    providerSessionId: 'chat-provider',
    cwd: '/workspace',
    workspaceKind: 'folder',
    ...overrides,
  });
}

function resume(init: SessionInitResult, historical?: SessionSummary) {
  return buildResumedSession({
    init,
    historical,
    appSessionId: historical?.appSessionId ?? 'child-provider',
    providerSessionId: historical?.providerSessionId ?? 'child-provider',
    defaults: {},
    maxContextTokensForModel: () => undefined,
    now: 999_999,
  }).summary;
}

test('resume keeps what the app stored over provider metadata', () => {
  // A cold resume keeps the persisted Mission Control proposal.
  const mission = storedChat({
    missionId: 'mission-id',
    sessionPurpose: 'mission-control',
    interactionMode: 'agi',
    proposal: '# Persisted plan',
  });
  assert.equal(
    resume({ settings: { interactionMode: 'agi' } }, mission).proposal,
    '# Persisted plan',
  );

  // Opening an old session resumes it in the background; that resume must not
  // stamp "now" into updatedAt or the session would jump to the top of the
  // list and read as unread in other windows.
  const read = resume({ settings: {} }, storedChat({ createdAt: 100, updatedAt: 200 }));
  assert.equal(read.updatedAt, 200);
  assert.equal(read.createdAt, 100);

  // An app-reanchored cwd wins over the provider's stale worktree path.
  const reanchored = resume(
    { cwd: '/repo/.worktrees/deleted', session: { cwd: '/repo/.worktrees/deleted' } },
    storedChat({ cwd: '/repo' }),
  );
  assert.equal(reanchored.cwd, '/repo');
});

test('a child provider cannot be resumed as a top-level session', () => {
  assert.throws(
    () => resume({ session: { decompSessionType: 'worker' } }),
    /cannot be resumed as top-level/i,
  );
});

test('provider resume summaries drop settings the harness discarded', () => {
  const stored = storedChat({ modelId: 'removed/model', reasoningEffort: 'high' });
  const droppedModel = buildResumedProviderSummary(stored, 'chat-app', {
    modelId: 'removed/model',
    reasoningEffort: 'high',
  });
  assert.equal(droppedModel.modelId, undefined);
  assert.equal(droppedModel.reasoningEffort, undefined);

  const droppedEffort = buildResumedProviderSummary(stored, 'chat-app', {
    reasoningEffort: 'high',
  });
  assert.equal(droppedEffort.modelId, 'removed/model');
  assert.equal(droppedEffort.reasoningEffort, undefined);
});
