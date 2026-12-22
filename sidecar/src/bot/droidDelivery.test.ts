import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DroidErrorType, type DroidStreamEvent } from '@factory/droid-sdk/node';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { droidexUserDataDir } from '../droidexPaths.js';
import type { SessionManager } from '../SessionManager.js';
import { enableAlt } from '../testing/leadToolFixture.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { botToolSet } from './botMcpServer.js';
import { sessionManagerHomeHost } from './BotRuntime.js';

/** Opens a Bot chat on Droid through the real session manager, with its first prompt tracked. */
async function openDroidBotChat(
  t: TestContext,
  chat: 'home' | 'child',
  beforeOpen: () => void = () => undefined,
) {
  const h = createSessionManagerTestContext({ realSessionTools: true });
  t.after(() => h.dispose());
  beforeOpen();
  h.manager.serveBot = () => ({ guidance: 'Bot.', handlers: {} });
  const host = sessionManagerHomeHost(h.manager);
  const release = host.reserve(chat);
  const first: { receipt?: Promise<AutomationDeliveryReceipt> } = {};
  await host.create(
    {
      type: 'session.create',
      clientRef: chat,
      title: chat,
      goal: '',
      cwd: h.home,
      provider: 'droid',
      sessionPurpose: chat === 'home' ? 'bot' : 'chat',
      interactionMode: 'auto',
      autonomy: 'off',
    },
    chat,
    {
      ...(chat === 'child' && { startedBy: { by: 'bot', botId: 'bot', commitmentId: 'c_1' } }),
      botTools: botToolSet(chat === 'home' ? 'home' : 'reader'),
      firstTurn: {
        prompt: () => 'First',
        isCurrent: () => true,
        deliveryId: 'first',
        dispatched: (receipt) => {
          first.receipt = receipt;
        },
      },
    },
  );
  release();
  const providerId = h.manager.sessionSummary(chat)?.providerSessionId;
  assert.ok(providerId, JSON.stringify(h.events));
  return { host, receipt: await first.receipt, droid: h.provider.session(providerId) };
}

for (const chat of ['home', 'child'] as const) {
  test(`a Bot ${chat} on Droid takes tracked prompts, and a crash never sends one Droid may have`, async (t) => {
    const { host, receipt, droid } = await openDroidBotChat(t, chat);
    assert.equal(receipt?.status, 'accepted');
    await receipt.settled;
    assert.equal(await host.reconcile(chat, 'first', 'droid'), 'delivered');

    const answer = droid.deferNextStream();
    const next = host.deliver(chat, 'Second', () => true, 'second');
    await droid.waitForPrompts(2);
    // A crash here leaves only what is on disk: Droid has the prompt and has not answered.
    assert.equal(await host.reconcile(chat, 'second', 'droid'), 'unknown');
    answer.resolve();
    const accepted = await next;
    assert.equal(accepted.status, 'accepted');
    await accepted.settled;
    assert.equal(await host.reconcile(chat, 'second', 'droid'), 'delivered');
    assert.deepEqual(droid.prompts, ['First', 'Second']);
    // One claimed but never handed over is safe to send again.
    assert.equal(await host.reconcile(chat, 'third', 'droid'), 'not-delivered');
  });
}

test('a prompt Droid hands back is never recorded as delivered', async (t) => {
  const { host, receipt: first, droid } = await openDroidBotChat(t, 'home');
  assert.equal(first?.status, 'accepted');
  await first.settled;
  const failure: DroidStreamEvent = {
    type: 'error',
    message: 'The prompt was refused.',
    errorType: DroidErrorType.ERROR,
    timestamp: new Date().toISOString(),
  };
  droid.queueStreamEvents([failure]);
  const receipt = await host.deliver('home', 'Second', () => true, 'second');
  assert.equal(receipt.status, 'unknown');
  assert.equal(await host.reconcile('home', 'second', 'droid'), 'unknown');
});

test('a Bot chat on Droid is sent nothing while its delivery cannot be recorded', async (t) => {
  const { receipt, droid } = await openDroidBotChat(t, 'home', () => {
    mkdirSync(droidexUserDataDir(), { recursive: true });
    writeFileSync(join(droidexUserDataDir(), 'droid-deliveries'), 'not a folder');
  });
  assert.equal(receipt?.status, 'unavailable');
  assert.deepEqual(droid.prompts, []);
});

test('an Alt login is ready on the models Droid lists for it, or says why it cannot be read', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'droidex-alt-login-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const manager = {
    readAltCatalog: () =>
      Promise.resolve({
        models: [
          { id: 'glm', isCustom: false },
          { id: 'custom:own', isCustom: true },
        ],
        defaultModelId: 'glm',
        defaultCoreModelId: 'glm',
      }),
  };
  const { readAltLogin } = sessionManagerHomeHost(manager as unknown as SessionManager);
  assert.equal((await readAltLogin('alt')).readiness, 'unauthenticated');

  await enableAlt(t, folder);
  assert.deepEqual(await readAltLogin('alt'), {
    readiness: 'ready',
    // Bot chats load none of the login's custom models.
    models: [{ id: 'glm', isCustom: false }],
    defaultModelId: 'glm',
    defaultCoreModelId: 'glm',
  });

  manager.readAltCatalog = () => Promise.reject(new Error('The login has expired.'));
  assert.deepEqual(await readAltLogin('alt'), {
    readiness: 'error',
    models: [],
    message: 'The login has expired.',
  });
});
