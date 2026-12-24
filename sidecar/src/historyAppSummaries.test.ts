import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionSummary } from '@droidex/protocol';
import { persistTestEvent, persistTestSummaries } from './testing/historyPersistenceFixture.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { assistantTextDelta } from './testing/fakeFactoryRuntime.js';
import {
  createSessionManagerTestContext,
  sessionUpdates,
  writeStartedDroidConversation,
} from './testing/sessionManagerTestContext.js';

const originalHome = process.env.HOME;
const home = mkdtempSync(join(tmpdir(), 'droid-history-home-'));
process.env.HOME = home;

const { HistoryIndex, applyCachedSummary } = await import('./history.js');

test.after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  rmSync(home, { recursive: true, force: true });
});

function summary(appSessionId: string, cwd: string): SessionSummary {
  const now = Date.now();
  return sessionSummary({
    appSessionId,
    title: 'Plain chat',
    cwd,
    workspaceKind: cwd ? 'folder' : 'none',
    createdAt: now,
    updatedAt: now,
  });
}

test('summaryPatchesAndHidden derives patches and hidden ids from one read', () => {
  const cwd = join(home, 'workspace-combined-read');
  const index = new HistoryIndex();
  persistTestSummaries([
    {
      ...summary('app-1', cwd),
      providerSessionId: 'cur-1',
      compactedFromProviderSessionIds: ['old-1'],
      tokensIn: 20,
      contextTokens: 800,
    },
  ]);
  for (let i = 0; i < 2; i++) {
    persistTestEvent({
      id: `compaction-app-1-${String(i)}`,
      appSessionId: 'app-1',
      sourceSessionId: 'app-1',
      role: 'primary',
      kind: 'compaction',
      ts: i,
    });
  }
  try {
    const { patches, hiddenProviderSessionIds } = index.summaryPatchesAndHidden();
    assert.equal(patches.get('app-1')?.providerSessionId, 'cur-1');
    assert.equal(patches.get('cur-1')?.tokensIn, 20);
    assert.equal(patches.get('cur-1')?.contextTokens, 800);
    assert.equal(patches.get('app-1')?.autoCompactions, 2);
    assert.deepEqual([...hiddenProviderSessionIds], ['old-1']);
  } finally {
    index.close();
  }
});

test('chat preferences survive canonical history writes and explicit-off overwrites', () => {
  const stored: SessionSummary = {
    ...summary('preferences-chat', join(home, 'workspace-preferences')),
    provider: 'claude',
    fastMode: true,
    contextWindowTokens: 1000000,
  };
  const index = new HistoryIndex();
  try {
    persistTestSummaries([stored]);
    const first = index.summaryPatchesAndHidden().patches.get('preferences-chat');
    assert.equal(first?.fastMode, true);
    assert.equal(first?.contextWindowTokens, 1000000);
    // Explicit off is a stored choice, not an absent one.
    persistTestSummaries([{ ...stored, fastMode: false, contextWindowTokens: 200000 }]);
    const second = index.summaryPatchesAndHidden().patches.get('preferences-chat');
    assert.equal(second?.fastMode, false);
    assert.equal(second?.contextWindowTokens, 200000);
  } finally {
    index.close();
  }
});

test('a Claude chat saved on the old ultra level reads as xhigh with Ultracode', () => {
  const id = 'ultra-chat';
  const file: SessionSummary = {
    ...summary(id, join(home, 'workspace-ultra')),
    provider: 'claude',
    reasoningEffort: 'ultra',
  };
  const index = new HistoryIndex();
  const read = (from: SessionSummary) => {
    const { reasoningEffort, ultracode } = applyCachedSummary(
      from,
      index.summaryPatchesAndHidden().patches,
    );
    return { reasoningEffort, ultracode };
  };
  try {
    assert.deepEqual(read(file), { reasoningEffort: 'xhigh', ultracode: true });
    persistTestSummaries([file]);
    assert.deepEqual(read(file), { reasoningEffort: 'xhigh', ultracode: true });
    // Turned off since, while the older session file still says ultra.
    persistTestSummaries([{ ...file, reasoningEffort: 'low', ultracode: false }]);
    assert.deepEqual(read(file), { reasoningEffort: 'low', ultracode: false });
    // Codex has a level by that name.
    assert.equal(
      read({
        ...file,
        appSessionId: 'codex-chat',
        providerSessionId: 'codex-chat',
        provider: 'codex',
      }).reasoningEffort,
      'ultra',
    );
  } finally {
    index.close();
  }
});

test('a resumed Droid starter holds only pending reports after ten wakes until a user sends', async (t) => {
  const h = createSessionManagerTestContext();
  let index = new HistoryIndex();
  t.after(async () => {
    await h.dispose();
    index.close();
  });
  t.mock.method(h.history, 'syncSummaries', persistTestSummaries);
  t.mock.method(h.history, 'summaryPatchesAndHidden', () => index.summaryPatchesAndHidden());
  for (const id of ['starter', 'child']) writeStartedDroidConversation(h.home, id);
  persistTestSummaries([
    {
      ...summary('child', ''),
      startedBy: { by: 'chat', appSessionId: 'starter', reportBack: true },
    },
  ]);
  const resume = () => h.handle({ type: 'session.resume', appSessionId: 'starter' });
  await resume();
  await h.handle({ type: 'session.resume', appSessionId: 'child' });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const report = async () => {
    h.provider.session('child').queueStreamEvents([assistantTextDelta('Done')]);
    const receipt = await h.deliverScheduledMessage('child', 'Continue', () => true);
    assert.equal(receipt.status, 'accepted');
    await receipt.settled;
    t.mock.timers.tick(3000);
    await h.waitForIdle();
  };
  for (let i = 0; i < 10; i++) await report();
  assert.equal(h.provider.session('starter').prompts.length, 10);
  await h.handle({ type: 'session.close', appSessionId: 'starter' });
  index.close();
  index = new HistoryIndex();
  const stored = () => index.summaryPatchesAndHidden().patches.get('starter');
  assert.equal(stored()?.reportWakes, 10);
  await resume();
  const latest = () => sessionUpdates(h.events, 'starter').at(-1);
  assert.equal(latest()?.reportWakes, 10);
  assert.equal(stored()?.reportsHeld, undefined);
  assert.equal(latest()?.reportsHeld, undefined);
  await report();
  const starter = h.provider.session('starter');
  assert.equal(latest()?.reportsHeld, true);
  assert.deepEqual(starter.prompts, []);
  await h.handle({ type: 'session.send', appSessionId: 'starter', text: 'Review' });
  assert.equal(stored()?.reportWakes, 0);
  assert.equal(latest()?.reportsHeld, undefined);
  t.mock.timers.tick(1);
  await h.waitForIdle();
  assert.equal(starter.prompts[0], 'Review');
  assert.match(starter.prompts[1], /finished, 1 line:\nDone$/);
  assert.equal(stored()?.reportWakes, 1);
});

test('a chat keeps its starter across restart and takeover only turns off reports', () => {
  const startedBy = { by: 'chat' as const, appSessionId: 'starter', reportBack: true };
  const chat = { ...summary('started', ''), startedBy };
  const first = new HistoryIndex();
  persistTestSummaries([chat]);
  first.close();
  const reopened = new HistoryIndex();
  try {
    const read = () => reopened.summaryPatchesAndHidden().patches.get('started')?.startedBy;
    assert.deepEqual(read(), startedBy);
    const takenOver = { ...startedBy, reportBack: false };
    persistTestSummaries([{ ...chat, startedBy: takenOver }]);
    assert.deepEqual(read(), takenOver);
  } finally {
    reopened.close();
  }
});

test('profile bindings survive restart and provider replacement and cannot switch accounts', () => {
  const stored = summary('alt-bound-chat', join(home, 'workspace-alt'));
  const first = new HistoryIndex();
  persistTestSummaries([{ ...stored, providerSessionId: 'alt-original', droidProfile: 'alt' }]);
  first.close();

  const reopened = new HistoryIndex();
  try {
    assert.equal(
      reopened.summaryPatchesAndHidden().patches.get('alt-bound-chat')?.droidProfile,
      'alt',
    );
    persistTestSummaries([
      {
        ...stored,
        providerSessionId: 'alt-compacted',
        compactedFromProviderSessionIds: ['alt-original'],
        droidProfile: 'alt',
      },
    ]);
    const { patches } = reopened.summaryPatchesAndHidden();
    assert.equal(patches.get('alt-compacted')?.droidProfile, 'alt');
    assert.equal(patches.get('alt-bound-chat')?.providerSessionId, 'alt-compacted');
    assert.throws(() => persistTestSummaries([stored]), /Droid profile.*cannot change/);
    const main = summary('main-bound-chat', join(home, 'workspace-main'));
    persistTestSummaries([main]);
    assert.throws(
      () => persistTestSummaries([{ ...main, droidProfile: 'alt' }]),
      /Droid profile.*cannot change/,
    );
  } finally {
    reopened.close();
  }
});

test('an Alt 2 binding survives restart and cannot move to Alt', () => {
  const stored: SessionSummary = {
    ...summary('alt2-bound-chat', join(home, 'workspace-alt2')),
    droidProfile: 'alt2',
  };
  const first = new HistoryIndex();
  persistTestSummaries([stored]);
  first.close();

  const reopened = new HistoryIndex();
  try {
    assert.equal(
      reopened.summaryPatchesAndHidden().patches.get('alt2-bound-chat')?.droidProfile,
      'alt2',
    );
    assert.throws(
      () => persistTestSummaries([{ ...stored, droidProfile: 'alt' }]),
      /Droid profile.*cannot change/,
    );
  } finally {
    reopened.close();
  }
});

test('a Project tool set survives restart for a chat with no app transcript', () => {
  const stored: SessionSummary = {
    ...summary('droid-worker', join(home, 'workspace-worker')),
    projectTools: 'worker-1',
  };
  const first = new HistoryIndex();
  persistTestSummaries([stored, summary('droid-plain', join(home, 'workspace-plain'))]);
  first.close();

  const reopened = new HistoryIndex();
  try {
    // A resume without the tools leaves the tool set the chat was given.
    persistTestSummaries([{ ...stored, projectTools: undefined }]);
    const { patches } = reopened.summaryPatchesAndHidden();
    assert.equal(patches.get('droid-worker')?.projectTools, 'worker-1');
    assert.equal(patches.get('droid-plain')?.projectTools, undefined);
  } finally {
    reopened.close();
  }
});
