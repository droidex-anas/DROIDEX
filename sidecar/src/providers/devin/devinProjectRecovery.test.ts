import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, fixture } from '../../testing/devinProviderFixture.js';
import { projectWorkerRecovery } from '../../testing/projectWorkerRecovery.js';
import { projectRuntime } from '../../testing/projectRuntimeFixture.js';
import { sessionSummary } from '../../testing/sessionSummaryFixture.js';
import { ProviderTranscriptFile } from '../ProviderTranscriptFile.js';
import { DevinProvider } from './DevinProvider.js';

test('Devin routes delayed titles outside a prompt refused during setup', async (t) => {
  const h = await fixture(t);
  const session = await h.create();
  const titles: string[] = [];
  session.onBackgroundEvent(({ sessionTitle }) => {
    if (sessionTitle) titles.push(sessionTitle);
  });
  const refused = collect(session.stream('unsent', undefined, false, () => false));
  const concurrent = assert.rejects(session.stream('second').next(), /already running/);
  session['handleNotification']({
    sessionId: session.providerSessionId,
    update: { sessionUpdate: 'session_info_update', title: 'Previous turn' },
  });
  await concurrent;
  assert.deepEqual(await refused, []);
  assert.deepEqual(titles, ['Previous turn']);
  const closing = collect(session.stream('closing', undefined, false, () => !session.isClosed));
  await Promise.all([session.close(), closing]);
  assert.deepEqual(
    (await h.requests()).filter((r) => r.method === 'session/prompt'),
    [],
  );
});

for (const revoke of [false, true]) {
  test(
    revoke
      ? 'Devin honors Off selected during Auto-fix repair'
      : 'Devin repairs a failed Auto-fix restore before the next ordinary prompt',
    async (t) => {
      const h = await fixture(t);
      const session = await h.create();
      await session.setAutonomy('high');
      const configure = session['configure'].bind(session);
      let allowed = true;
      session['configure'] = async (id, value) => {
        if (value === 'bypass') throw new Error('restore failed');
        await configure(id, value);
        if (value === 'accept-edits') allowed = false;
      };
      assert.deepEqual(await collect(session.stream('unsent', undefined, true, () => allowed)), []);
      let revocation: Promise<void> | undefined;
      session['configure'] = async (id, value) => {
        if (revoke && value === 'bypass') revocation = session.setAutonomy('off');
        await configure(id, value);
      };
      await collect(session.stream('empty'));
      await revocation;
      const modes = [];
      let mode;
      for (const request of await h.requests()) {
        if (request.method === 'session/set_config_option') mode = request.params?.value;
        if (request.method === 'session/prompt') modes.push(mode);
      }
      assert.deepEqual(modes, [revoke ? 'accept-edits' : 'bypass']);
    },
  );
}

test('archiving during Devin Auto-fix setup cancels a done worker before dispatch', async (t) => {
  const appSessionId = 'finished';
  const { h, runtime, projects, id } = await projectRuntime([
    {
      id: 'T1',
      title: 'Build the release',
      state: 'working',
      workers: [{ id: 'W1', state: 'done', harness: 'devin', label: 'builder', appSessionId }],
    },
  ]);
  t.after(async () => {
    runtime.close();
    await h.dispose();
  });
  const devin = await fixture(t);
  const original = await devin.create();
  await original.close();
  const summary = sessionSummary({
    appSessionId,
    provider: 'devin',
    providerSessionId: original.providerSessionId,
    cwd: devin.cwd,
    projectTools: 'worker-5',
    autonomy: 'high',
  });
  const transcript = new ProviderTranscriptFile(appSessionId, () => summary);
  await transcript.appendPrompt('Original assignment');
  await transcript.flush();
  h.fixture.seedHistorySummaries([summary]);
  await h.whenSessionHistoryReady();

  const resume = DevinProvider.prototype.resume;
  t.mock.method(
    DevinProvider.prototype,
    'resume',
    async function (this: DevinProvider, ...args: Parameters<typeof resume>) {
      const session = await resume.apply(this, args);
      const setAutoFix = session['setAutoFix'].bind(session);
      session['setAutoFix'] = async (active) => {
        await setAutoFix(active);
        if (active) await projects.archive(id, true);
      };
      return session;
    },
  );
  const receipt = await runtime.autoFix(appSessionId, 'Fix CI', () => true);
  if (receipt.status === 'accepted') await receipt.settled;
  assert.ok(projects.find(id)?.archivedAt);
  assert.deepEqual(
    (await devin.requests()).filter((r) => r.method === 'session/prompt'),
    [],
  );
  assert.equal(receipt.status, 'cancelled');
  assert.equal(h.manager.isSessionLive(appSessionId), false);
});

test('Devin Full access sends Auto-fix through approval and restores bypass after refusal', async (t) => {
  const h = await fixture(t);
  const session = await h.create();
  await session.setAutonomy('high');
  const turn = session.stream('empty', undefined, true);
  assert.deepEqual((await turn.next()).value, { done: true });
  assert.equal(session.autonomy, 'high');
  await turn.return();
  await assert.rejects(collect(session.stream('refuse', undefined, true)), /Devin refused/);
  let mode;
  const promptModes = [];
  for (const request of await h.requests()) {
    if (request.method === 'session/set_config_option') mode = request.params?.value;
    if (request.method === 'session/prompt') promptModes.push(mode);
  }
  assert.deepEqual(promptModes, ['accept-edits', 'accept-edits']);
  assert.equal(mode, 'bypass');
});

test('Auto-fix clamps bypass before a queued Devin downgrade can take effect', async (t) => {
  const h = await fixture(t);
  const session = await h.create();
  await session.setAutonomy('high');
  const turn = collect(session.stream('empty', undefined, true));
  // Let the turn enqueue its clamp, but not yet dispatch the native mode change.
  await Promise.resolve();
  await Promise.all([turn, session.setAutonomy('low')]);
  let mode;
  const promptModes = [];
  for (const request of await h.requests()) {
    if (request.method === 'session/set_config_option') mode = request.params?.value;
    if (request.method === 'session/prompt') promptModes.push(mode);
  }
  assert.deepEqual(promptModes, ['accept-edits']);
  assert.equal(session.autonomy, 'low');
});

test(
  'Devin sends Project worker guidance for recovery and normal turns without recording it',
  { timeout: 12_000 },
  async (t) => {
    const recovery = projectWorkerRecovery();
    try {
      const h = await fixture(t);
      const session = await h.create();
      await session.close();
      await recovery.verify('devin', session.providerSessionId, h.cwd, h.requests);
    } finally {
      await recovery.close();
    }
  },
);
