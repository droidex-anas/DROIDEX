import assert from 'node:assert/strict';
import test from 'node:test';

import type { SessionInitResult } from './DroidRuntime.js';
import { lookFromId, type SessionSummary } from '@droidex/protocol';
import { buildResumedSession } from './sessionOpening.js';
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
    isTeammate: () => false,
    now: 999_999,
  }).summary;
}

test('resume keeps what the app stored over provider metadata', () => {
  // A chat Droid still holds in its mission mode opens as an ordinary one.
  const mission = resume({ settings: { interactionMode: 'agi' } }, storedChat());
  assert.deepEqual([mission.sessionPurpose, mission.interactionMode], ['chat', 'auto']);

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

test('a Droid chat keeps its teammate when it reopens', () => {
  const teammate = { id: 'qa', name: 'QA', look: lookFromId('qa') };
  const reopened = resume({ settings: {} }, storedChat({ teammate }));
  assert.deepEqual(reopened.teammate, teammate);
});
