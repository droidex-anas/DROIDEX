import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { providerSessionsDir } from './droidexPaths.js';
import type { Provider, ProviderModelSettings } from './providers/session.js';
import { SessionModelSettings } from './SessionModelSettings.js';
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

function realSettingsHarness(
  appSessionId: string,
  providerSessionId: string | undefined,
  refreshPrimary: () => Promise<void> = async () => undefined,
  validateModelSettings?: () => Promise<void>,
  onPrimaryModelChanged: () => Promise<void> = () => Promise.resolve(),
) {
  // The harness owns the registry the settings object needs, while the harness
  // callbacks that use settings run only after both are constructed.
  // eslint-disable-next-line prefer-const -- assigned after the owning harness exists
  let settings!: SessionModelSettings;
  const h = createHarness(
    [
      summary(appSessionId, providerSessionId ?? appSessionId, {
        provider: 'opencode',
        modelId: 'removed/model',
        reasoningEffort: 'high',
        ...(providerSessionId === undefined ? { providerSessionId: undefined } : {}),
      }),
    ],
    undefined,
    {
      waitForSettingsMutations: (id) => settings.waitForMutations(id),
      applyPendingSettingsToSummary: (item) => settings.project(item),
      discardPendingSettings: (id, discarded) => settings.discardPending(id, discarded),
      applyPendingSessionSettings: (id) => settings.applyPending(id),
    },
  );
  const errors: { message?: string }[] = [];
  settings = new SessionModelSettings({
    registry: h.registry,
    runtime: h.runtime,
    getFactoryDefaults: async () => ({}),
    providerDefaultModelId: () => 'model-default',
    knownModel: () => undefined,
    maxContextTokensForModel: () => undefined,
    isShutdownStarted: () => false,
    validateModelSettings,
    refreshPrimary,
    onPrimaryModelChanged,
    onSettled: () => undefined,
    emitError: (error) => errors.push(error),
  });
  return { h, settings, errors };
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

test('resume-handed and newer choices apply in user order', async (t) => {
  const applyGate = turnGate();
  let validated = false;
  const { h, settings } = realSettingsHarness(
    'discarded-racing-chat',
    'discarded-racing-provider',
    () => applyGate.promise,
    async () => {
      validated = true;
    },
  );
  t.after(() => applyGate.resolve());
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
  const changed = settings.update('discarded-racing-chat', 'primary', {
    modelId: 'replacement/model',
    reasoningEffort: 'low',
  });
  // Validation is the last awaited hook before the write enters the strict
  // queue behind registration; everything between is synchronous microtask
  // work, so a few ticks after it the write is certainly queued.
  while (!validated) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  for (let tick = 0; tick < 4; tick += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  gate.resolve();
  while (!h.registry.getLive('discarded-racing-chat')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const newer = settings.update('discarded-racing-chat', 'primary', {
    modelId: 'newest/model',
    reasoningEffort: 'medium',
  });
  applyGate.resolve();

  assert.equal(await changed, true);
  assert.equal(await newer, true);
  assert.ok(await resumed);
  assert.equal(h.registry.getCanonicalSummary('discarded-racing-chat')?.modelId, 'newest/model');
  assert.equal(h.registry.getCanonicalSummary('discarded-racing-chat')?.reasoningEffort, 'medium');
  assert.deepEqual(await transcriptSettings('discarded-racing-chat'), {
    modelId: 'newest/model',
    reasoningEffort: 'medium',
  });
});

test('a legacy choice still validating when registration finishes is handed to the resume', async (t) => {
  const validationGate = turnGate();
  const { h, settings } = realSettingsHarness(
    'discarded-validating-chat',
    undefined,
    async () => undefined,
    () => validationGate.promise,
  );
  t.after(() => validationGate.resolve());
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-validating-chat');
  h.setProvider(discardingResumeProvider());

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-validating-chat');
  while (!h.calls.some((call) => call.method === 'syncSummaries')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const changed = settings.update('discarded-validating-chat', 'primary', {
    modelId: 'validating/model',
    reasoningEffort: 'low',
  });
  registrationGate.resolve();
  while (!h.registry.getLive('discarded-validating-chat')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  validationGate.resolve();

  assert.equal(await changed, true);
  assert.ok(await resumed);
  assert.equal(
    h.registry.getCanonicalSummary('discarded-validating-chat')?.modelId,
    'validating/model',
  );
  assert.equal(h.registry.getCanonicalSummary('discarded-validating-chat')?.reasoningEffort, 'low');
  assert.deepEqual(await transcriptSettings('discarded-validating-chat'), {
    modelId: 'validating/model',
    reasoningEffort: 'low',
  });
});

test('a crossing choice that names the discarded model evaporates at the handoff', async (t) => {
  const validationGate = turnGate();
  const { h, settings } = realSettingsHarness(
    'discarded-crossing-chat',
    'discarded-crossing-provider',
    async () => undefined,
    () => validationGate.promise,
  );
  t.after(() => validationGate.resolve());
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-crossing-chat');
  const setModelCalls: ProviderModelSettings[] = [];
  h.setProvider(
    discardingResumeProvider(async (applied) => {
      setModelCalls.push(applied);
    }),
  );

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-crossing-chat');
  while (!h.calls.some((call) => call.method === 'syncSummaries')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const changed = settings.update('discarded-crossing-chat', 'primary', {
    modelId: 'removed/model',
  });
  registrationGate.resolve();
  while (!h.registry.getLive('discarded-crossing-chat')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  validationGate.resolve();

  assert.equal(await changed, false);
  assert.ok(await resumed);
  assert.deepEqual(setModelCalls, []);
  assert.notEqual(
    h.registry.getCanonicalSummary('discarded-crossing-chat')?.modelId,
    'removed/model',
  );
  assert.deepEqual(await transcriptSettings('discarded-crossing-chat'), {
    modelId: null,
    reasoningEffort: null,
  });
});

test('a rejected live handoff leaves nothing durable or pending', async (t) => {
  const validationGate = turnGate();
  const { h, settings, errors } = realSettingsHarness(
    'discarded-rejecting-chat',
    'discarded-rejecting-provider',
    async () => undefined,
    () => validationGate.promise,
  );
  t.after(() => validationGate.resolve());
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-rejecting-chat');
  const setModelCalls: ProviderModelSettings[] = [];
  h.setProvider(
    discardingResumeProvider(async (applied) => {
      setModelCalls.push(applied);
      throw new Error('provider rejected the model');
    }),
  );

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-rejecting-chat');
  while (!h.calls.some((call) => call.method === 'syncSummaries')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const changed = settings.update('discarded-rejecting-chat', 'primary', {
    modelId: 'replacement/model',
  });
  registrationGate.resolve();
  while (!h.registry.getLive('discarded-rejecting-chat')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  validationGate.resolve();

  assert.equal(await changed, false);
  assert.ok(await resumed);
  assert.equal(setModelCalls.length, 1);
  assert.equal(errors.length, 1);
  assert.notEqual(
    h.registry.getCanonicalSummary('discarded-rejecting-chat')?.modelId,
    'replacement/model',
  );
  assert.deepEqual(await transcriptSettings('discarded-rejecting-chat'), {
    modelId: null,
    reasoningEffort: null,
  });
  // The rejected choice is gone from pending, so the next send does not retry it.
  assert.equal(await settings.applyPending('discarded-rejecting-chat'), true);
  assert.equal(setModelCalls.length, 1);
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

test('a write-first rejected handoff leaves nothing durable or pending', async (t) => {
  let validated = false;
  const { h, settings, errors } = realSettingsHarness(
    'discarded-writefirst-chat',
    'discarded-writefirst-provider',
    async () => undefined,
    async () => {
      validated = true;
    },
  );
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-writefirst-chat');
  const setModelCalls: ProviderModelSettings[] = [];
  h.setProvider(
    discardingResumeProvider(async (applied) => {
      setModelCalls.push(applied);
      throw new Error('provider rejected the model');
    }),
  );

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-writefirst-chat');
  while (!h.calls.some((call) => call.method === 'syncSummaries')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  // Validation resolves while registration is still inside the history flush,
  // so this write is fully prepared and queued behind it in the strict queue.
  const changed = settings.update('discarded-writefirst-chat', 'primary', {
    modelId: 'replacement/model',
  });
  while (!validated) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  for (let tick = 0; tick < 4; tick += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  registrationGate.resolve();

  assert.equal(await changed, false);
  assert.ok(await resumed);
  assert.equal(setModelCalls.length, 1);
  assert.equal(errors.length, 1);
  assert.notEqual(
    h.registry.getCanonicalSummary('discarded-writefirst-chat')?.modelId,
    'replacement/model',
  );
  assert.deepEqual(await transcriptSettings('discarded-writefirst-chat'), {
    modelId: null,
    reasoningEffort: null,
  });
  assert.equal(await settings.applyPending('discarded-writefirst-chat'), true);
  assert.equal(setModelCalls.length, 1);
});

test('a write-first partially discarded choice never reaches the durable file', async (t) => {
  let validated = false;
  const { h, settings } = realSettingsHarness(
    'discarded-writefirst-partial-chat',
    'discarded-writefirst-partial-provider',
    async () => undefined,
    async () => {
      validated = true;
    },
  );
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-writefirst-partial-chat');
  const setModelCalls: ProviderModelSettings[] = [];
  h.setProvider(
    discardingResumeProvider(async (applied) => {
      setModelCalls.push(applied);
    }),
  );

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-writefirst-partial-chat');
  while (!h.calls.some((call) => call.method === 'syncSummaries')) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  // Validation resolves while registration is still inside the history flush,
  // so this write is fully prepared and queued behind it in the strict queue,
  // and the resume reset write can observe its unfiltered projection.
  const changed = settings.update('discarded-writefirst-partial-chat', 'primary', {
    modelId: 'removed/model',
    reasoningEffort: 'low',
  });
  while (!validated) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  for (let tick = 0; tick < 4; tick += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  registrationGate.resolve();

  await changed;
  assert.ok(await resumed);
  // The discarded model never reaches the provider or the durable file, while
  // the surviving effort choice is applied and persisted.
  assert.ok(!setModelCalls.some((applied) => applied.modelId === 'removed/model'));
  assert.ok(setModelCalls.some((applied) => applied.reasoningEffort === 'low'));
  const file = (await transcriptSettings('discarded-writefirst-partial-chat')) as Record<
    string,
    unknown
  >;
  assert.notEqual(file.modelId, 'removed/model');
  assert.equal(file.reasoningEffort, 'low');
});

test('a discarded crossing choice does not erase an older valid pending choice', async (t) => {
  let validated = false;
  const { h, settings } = realSettingsHarness(
    'discarded-older-valid-chat',
    'discarded-older-valid-provider',
    async () => undefined,
    async () => {
      validated = true;
    },
  );
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-older-valid-chat');
  const setModelCalls: ProviderModelSettings[] = [];
  h.setProvider(
    discardingResumeProvider(async (applied) => {
      setModelCalls.push(applied);
    }),
  );

  // A valid closed choice settles into pending before the resume starts.
  assert.equal(
    await settings.update('discarded-older-valid-chat', 'primary', {
      modelId: 'replacement/model',
    }),
    true,
  );

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-older-valid-chat');
  // The first flush is registration's own strict write, which is past the
  // settings-mutation wait; starting the crossing write here cannot deadlock it.
  while (flushes === 0) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const crossing = settings.update('discarded-older-valid-chat', 'primary', {
    modelId: 'removed/model',
  });
  while (!validated) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  for (let tick = 0; tick < 4; tick += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  registrationGate.resolve();

  await crossing;
  assert.ok(await resumed);
  // The discarded incoming model evaporates without destroying the older
  // pending choice, which the handoff still applies to the live runtime.
  assert.ok(!setModelCalls.some((applied) => applied.modelId === 'removed/model'));
  assert.ok(setModelCalls.some((applied) => applied.modelId === 'replacement/model'));
  assert.equal(
    h.registry.getCanonicalSummary('discarded-older-valid-chat')?.modelId,
    'replacement/model',
  );
  assert.deepEqual(await transcriptSettings('discarded-older-valid-chat'), {
    modelId: 'replacement/model',
    reasoningEffort: null,
  });
});

test('a partially discarded crossing choice records no model switch row', async (t) => {
  let validated = false;
  const rows: { to: string }[] = [];
  const { h, settings } = realSettingsHarness(
    'discarded-partial-chat',
    'discarded-partial-provider',
    async () => undefined,
    async () => {
      validated = true;
    },
    async () => {
      rows.push({ to: 'row' });
    },
  );
  t.after(() => h.lifecycle.closeAll());
  await writeSessionStart('discarded-partial-chat');
  const setModelCalls: ProviderModelSettings[] = [];
  h.setProvider(
    discardingResumeProvider(async (applied) => {
      setModelCalls.push(applied);
    }),
  );

  const registrationGate = turnGate();
  t.after(() => registrationGate.resolve());
  let flushes = 0;
  h.history.flush = () => {
    flushes += 1;
    return flushes === 1 ? registrationGate.promise : Promise.resolve();
  };

  const resumed = h.lifecycle.resume('discarded-partial-chat');
  while (flushes === 0) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const crossing = settings.update('discarded-partial-chat', 'primary', {
    modelId: 'removed/model',
    reasoningEffort: 'low',
  });
  while (!validated) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  for (let tick = 0; tick < 4; tick += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  registrationGate.resolve();

  await crossing;
  assert.ok(await resumed);
  assert.deepEqual(rows, []);
  assert.ok(!setModelCalls.some((applied) => applied.modelId === 'removed/model'));
  assert.equal(h.registry.getCanonicalSummary('discarded-partial-chat')?.reasoningEffort, 'low');
  assert.notEqual(
    h.registry.getCanonicalSummary('discarded-partial-chat')?.modelId,
    'removed/model',
  );
});

function discardingResumeProvider(
  setModel: (settings: ProviderModelSettings) => Promise<void> = () => Promise.resolve(),
): Provider {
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
        setModel,
        setAutonomy: () => Promise.resolve(),
        interrupt: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
}
