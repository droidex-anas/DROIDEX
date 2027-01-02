import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookFromId, REPORT_WAKE_LIMIT, type SessionSummary } from '@droidex/protocol';
import { isServerEvent } from '@droidex/protocol/wire';
import { persistTestSummaries, readTestSetting } from './testing/historyPersistenceFixture.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';
import { reconciledHistorySessions } from './testing/historyCharacterizationSupport.js';
import { ProviderTranscriptFile } from './providers/ProviderTranscriptFile.js';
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
  const claude: SessionSummary = {
    ...summary('ultra-chat', join(home, 'workspace-ultra')),
    provider: 'claude',
    reasoningEffort: 'ultra',
  };
  const index = new HistoryIndex();
  const read = (session: SessionSummary) => {
    const { patches } = index.summaryPatchesAndHidden();
    const { reasoningEffort, ultracode } = applyCachedSummary(session, patches);
    return [reasoningEffort, ultracode];
  };
  try {
    assert.deepEqual(read(claude), ['xhigh', true]);
    // Turned off since, on a chat whose level never changed.
    persistTestSummaries([{ ...claude, ultracode: false }]);
    assert.deepEqual(read(claude), ['xhigh', false]);
    // Codex has a level by that name.
    assert.deepEqual(
      read({ ...summary('codex-chat', ''), provider: 'codex', reasoningEffort: 'ultra' }),
      ['ultra', undefined],
    );
  } finally {
    index.close();
  }
});

test('a resumed Droid starter holds only pending reports after reaching the wake limit until a user sends', async (t) => {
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
  for (let i = 0; i < REPORT_WAKE_LIMIT; i++) await report();
  assert.equal(h.provider.session('starter').prompts.length, REPORT_WAKE_LIMIT);
  await h.handle({ type: 'session.close', appSessionId: 'starter' });
  index.close();
  index = new HistoryIndex();
  const stored = () => index.summaryPatchesAndHidden().patches.get('starter');
  assert.equal(stored()?.reportWakes, REPORT_WAKE_LIMIT);
  await resume();
  const latest = () => sessionUpdates(h.events, 'starter').at(-1);
  assert.equal(latest()?.reportWakes, REPORT_WAKE_LIMIT);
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

test('Bot Home and children restart whole, and a file with half a Bot record is not listed', async () => {
  const startedBy = { by: 'bot' as const, botId: 'bot-1', commitmentId: 'c_1' };
  const bot = (appSessionId: string, patch: Partial<SessionSummary>): SessionSummary => ({
    ...summary(appSessionId, ''),
    provider: 'codex',
    ...patch,
  });
  const home = bot('bot-home', { sessionPurpose: 'bot', botTools: 'home-0b1c2d3e' });
  const child = bot('bot-child', { startedBy, botTools: 'writer-3f9a1c2e' });
  const fileOnly = bot('bot-file-child', { startedBy, botTools: 'reader-3f9a1c2e' });
  const halfRecord = bot('bot-half', { botTools: 'reader-3f9a1c2e' });
  const homeWithoutTools = bot('bot-home-no-tools', { sessionPurpose: 'bot' });
  const homeWithBadStarter = bot('bot-home-bad-starter', {
    sessionPurpose: 'bot',
    botTools: 'home-0b1c2d3e',
    startedBy: { by: 'bot', botId: 'bot-1' } as unknown as SessionSummary['startedBy'],
  });
  const broken = [halfRecord, homeWithoutTools, homeWithBadStarter];
  for (const session of [home, child, fileOnly, ...broken]) {
    const file = new ProviderTranscriptFile(session.appSessionId, () => session);
    await file.appendPrompt('Fix the auth test');
    await file.flush();
  }
  persistTestSummaries([home, child]);
  // A DROIDEX from before Bot reads this scope for every chat, and refuses the whole list over a Bot in it.
  assert.equal(readTestSetting(`session.started-by:${child.appSessionId}`), undefined);

  const restored = new Map(
    reconciledHistorySessions().map(({ summary: row }) => [row.appSessionId, row]),
  );
  for (const expected of [home, child, fileOnly]) {
    const row = restored.get(expected.appSessionId);
    assert.ok(row, expected.appSessionId);
    assert.deepEqual(
      [row.sessionPurpose, row.startedBy, row.botTools],
      [expected.sessionPurpose, expected.startedBy, expected.botTools],
    );
    assert.equal(isServerEvent({ type: 'session.updated', session: row }), true);
  }
  for (const { appSessionId } of broken) assert.equal(restored.has(appSessionId), false);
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

test('a chat that changed its harness restarts on the new one, and any other as it was', async () => {
  const began = (id: string): SessionSummary => ({
    ...summary(id, ''),
    provider: 'codex',
    resumeId: `thread-${id}`,
    canvasTools: 'v2',
    modelId: 'gpt-codex',
    reasoningEffort: 'high',
  });
  const switched = began('switched');
  const untouched = began('untouched');
  for (const chat of [switched, untouched]) {
    const file = new ProviderTranscriptFile(chat.appSessionId, () => chat);
    await file.appendPrompt('Fix the auth test');
    await file.flush();
  }
  persistTestSummaries([switched, untouched]);
  const { provider, resumeId, canvasTools } = switched;
  const leftHarnesses = [{ provider, providerSessionId: 'switched', resumeId, canvasTools }];
  persistTestSummaries([{ ...summary('switched', ''), provider: 'claude', leftHarnesses }]);

  const restored = new Map(
    reconciledHistorySessions().map(({ summary: row }) => [row.appSessionId, row]),
  );
  const row = restored.get('switched');
  assert.equal(row?.provider, 'claude');
  assert.deepEqual(row.leftHarnesses, leftHarnesses);
  // The transcript's first line still gives the harness it began on these.
  for (const field of ['resumeId', 'canvasTools', 'modelId', 'reasoningEffort'] as const) {
    assert.equal(row[field], undefined, field);
    assert.equal(restored.get('untouched')?.[field], untouched[field], field);
  }
  assert.equal(restored.get('untouched')?.provider, 'codex');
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

test('a chat with a teammate survives canonical history writes and passes the wire schema', () => {
  const teammate = { id: 'reviewer', name: 'Reviewer', look: lookFromId('reviewer') };
  const stored: SessionSummary = {
    ...summary('teammate-chat', join(home, 'workspace-teammate')),
    teammate,
  };
  const index = new HistoryIndex();
  try {
    persistTestSummaries([stored]);
    const patch = index.summaryPatchesAndHidden().patches.get('teammate-chat');
    assert.deepEqual(patch?.teammate, teammate);
    const merged = applyCachedSummary(
      summary('teammate-chat', stored.cwd),
      index.summaryPatchesAndHidden().patches,
    );
    assert.deepEqual(merged.teammate, teammate);
    assert.equal(isServerEvent({ type: 'sessions.list', sessions: [merged] }), true);
  } finally {
    index.close();
  }
});
