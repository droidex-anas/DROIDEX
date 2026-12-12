import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { providerSessionsDir } from './droidexPaths.js';
import type { Provider } from './providers/session.js';
import { createHarness, summary } from './testing/sessionLifecycleHarness.js';

async function writeSessionStart(appSessionId: string): Promise<void> {
  await mkdir(providerSessionsDir(), { recursive: true });
  await writeFile(
    join(providerSessionsDir(), `${appSessionId}.jsonl`),
    `${JSON.stringify({ type: 'session_start' })}\n`,
  );
}

function discardingHarness(appSessionId: string, providerSessionId: string) {
  return createHarness([
    summary(appSessionId, providerSessionId, {
      provider: 'opencode',
      modelId: 'removed/model',
      reasoningEffort: 'high',
    }),
  ]);
}

function transcriptSettings(appSessionId: string): Promise<unknown> {
  return readFile(join(providerSessionsDir(), `${appSessionId}.settings.json`), 'utf8').then(
    (text) => JSON.parse(text),
  );
}

function turnGate() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve: () => resolve() };
}

test('discarded ACP resume settings stay cleared in provider transcript settings', async (t) => {
  const h = discardingHarness('discarded-chat', 'discarded-provider');
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-chat');
  h.setProvider(discardingResumeProvider());

  const resumed = await h.lifecycle.resume('discarded-chat');

  assert.ok(resumed);
  assert.equal(resumed.summary.modelId, undefined);
  assert.equal(resumed.summary.reasoningEffort, undefined);
  assert.deepEqual(await transcriptSettings('discarded-chat'), {
    modelId: null,
    reasoningEffort: null,
  });
});

test('a newer projected choice wins over discarded resume settings', async (t) => {
  const h = discardingHarness('discarded-projected-chat', 'discarded-projected-provider');
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-projected-chat');
  h.setProjection({ modelId: 'replacement/model', reasoningEffort: 'low' });
  h.setProvider(discardingResumeProvider());

  assert.ok(await h.lifecycle.resume('discarded-projected-chat'));
  assert.deepEqual(await transcriptSettings('discarded-projected-chat'), {
    modelId: 'replacement/model',
    reasoningEffort: 'low',
  });
});

test('a choice settled while resume registration persists wins over discarded settings', async (t) => {
  const h = discardingHarness('discarded-racing-chat', 'discarded-racing-provider');
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-racing-chat');
  h.setProvider(discardingResumeProvider());
  const gate = turnGate();
  t.after(() => gate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? gate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-racing-chat');
  while (!h.calls.some((call) => call.method === 'syncSummaries')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  h.setProjection({ modelId: 'replacement/model', reasoningEffort: 'low' });
  gate.resolve();

  assert.ok(await resumed);
  assert.deepEqual(await transcriptSettings('discarded-racing-chat'), {
    modelId: 'replacement/model',
    reasoningEffort: 'low',
  });
});

test('a rejected projected choice does not survive discarded resume settings', async (t) => {
  const h = discardingHarness('discarded-rejected-chat', 'discarded-rejected-provider');
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-rejected-chat');
  h.setProjection({ modelId: 'removed/model', reasoningEffort: 'high' });
  h.setProvider(discardingResumeProvider());

  assert.ok(await h.lifecycle.resume('discarded-rejected-chat'));
  assert.equal(h.registry.getCanonicalSummary('discarded-rejected-chat')?.modelId, undefined);
  assert.equal(
    h.registry.getCanonicalSummary('discarded-rejected-chat')?.reasoningEffort,
    undefined,
  );
  assert.deepEqual(await transcriptSettings('discarded-rejected-chat'), {
    modelId: null,
    reasoningEffort: null,
  });
});

test('a failed discarded resume registration leaves transcript settings untouched', async (t) => {
  const h = discardingHarness('discarded-failed-chat', 'discarded-failed-provider');
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-failed-chat');
  h.history.nextSyncError = new Error('history unavailable');
  h.setProvider(discardingResumeProvider());

  assert.equal(await h.lifecycle.resume('discarded-failed-chat'), undefined);
  assert.equal(
    existsSync(join(providerSessionsDir(), 'discarded-failed-chat.settings.json')),
    false,
  );
});

function discardingResumeProvider(): Provider {
  return {
    kind: 'opencode',
    create: () => Promise.reject(new Error('unexpected create')),
    fork: () => Promise.reject(new Error('unexpected fork')),
    readUsage: () => Promise.reject(new Error('unexpected usage read')),
    resume: (id) =>
      Promise.resolve({
        provider: 'opencode',
        providerSessionId: id,
        autonomy: 'low',
        discardedResumeSettings: { modelId: 'removed/model', reasoningEffort: 'high' },
        async *stream() {},
        steer: () => Promise.resolve(false),
        setModel: () => Promise.resolve(),
        setAutonomy: () => Promise.resolve(),
        interrupt: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
}
