import assert from 'node:assert/strict';
import test from 'node:test';

import { FakeFactorySession } from '../testing/fakeFactoryRuntime.js';
import { projectRuntime } from '../testing/projectRuntimeFixture.js';

test('a wake meant for a lead replaced mid-delivery goes to its replacement, not the old chat', async (t) => {
  const { h, runtime, projects, id, historyLoaded } = await projectRuntime();
  t.after(async () => {
    runtime.close();
    await projects.rename(id, 'Release');
    await h.dispose();
  });
  const first = new FakeFactorySession('lead', {}, h.calls);
  const second = new FakeFactorySession('lead-2', {}, h.calls);
  h.runtime.createQueue.push(first, second);
  await projects.queueWake(id, { kind: 'message', text: 'Ship it' });
  historyLoaded.resolve();
  await runtime.start();
  await first.waitForPrompts(1);
  const replaced = projects.find(id)?.lead.appSessionId;

  const deliver = h.manager.deliverScheduledMessage.bind(h.manager);
  const handoff = t.mock.method(
    h.manager,
    'deliverScheduledMessage',
    async (...args: Parameters<typeof deliver>) => {
      // The user picks another lead while the old one is still taking the wake.
      if (handoff.mock.callCount() === 0)
        await projects.setLead(id, { provider: 'droid', modelId: 'other-model' });
      return deliver(...args);
    },
  );
  await projects.queueWake(id, { kind: 'message', text: 'Also the changelog' });
  await second.waitForPrompts(1);
  assert.match(second.prompts[0] ?? '', /Also the changelog/);
  assert.equal(first.prompts.length, 1);
  assert.notEqual(projects.find(id)?.lead.appSessionId, replaced);
  // The replaced lead's tools no longer work, so its turn is stopped.
  assert.ok(h.calls.some((call) => call.method === 'interrupt' && call.args[0] === 'lead'));
});
