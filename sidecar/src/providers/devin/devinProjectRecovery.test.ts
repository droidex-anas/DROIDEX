import test from 'node:test';
import assert from 'node:assert/strict';
import { collect, fixture } from '../../testing/devinProviderFixture.js';
import { projectWorkerRecovery } from '../../testing/projectWorkerRecovery.js';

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
