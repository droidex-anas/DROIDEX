import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderStatus, ProviderKind, SkillInfo } from '@droidex/protocol';

import { ProviderProbes, type ProviderProbe } from './providerProbes.js';

test('a provider that answers is announced while its sibling is still probing', async () => {
  let answerCodex: (status: ProviderStatus) => void = () => undefined;
  const announced: ProviderKind[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      ['claude', () => Promise.resolve({ provider: 'claude', readiness: 'ready', models: [] })],
      [
        'codex',
        () =>
          new Promise((resolve) => {
            answerCodex = resolve;
          }),
      ],
    ]),
    (provider) => announced.push(provider),
  );

  const round = probes.refresh();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(announced, ['claude']);
  assert.equal(probes.status('claude')?.readiness, 'ready');
  assert.equal(probes.status('codex'), undefined);

  answerCodex({ provider: 'codex', readiness: 'ready', models: [] });
  await round;
  assert.deepEqual(announced, ['claude', 'codex']);
});

test('a check asks at once, waits only for its own provider, and one that failed is asked again', async () => {
  const asked: ProviderKind[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'claude',
        () => {
          asked.push('claude');
          return asked.length === 1
            ? Promise.reject(new Error('spawn failed'))
            : Promise.resolve({ provider: 'claude', readiness: 'ready', models: [] });
        },
      ],
      ['codex', () => Promise.resolve({ provider: 'codex', readiness: 'ready', models: [] })],
    ]),
  );
  await probes.whenChecked('claude');
  assert.equal(probes.status('claude'), undefined);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await probes.whenChecked('claude');
  assert.equal(probes.status('claude')?.readiness, 'ready');
  assert.deepEqual(asked, ['claude', 'claude']);

  // OpenCode never answers, and holds nobody else up.
  const slow = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      ['opencode', () => new Promise(() => undefined)],
      ['codex', () => Promise.resolve({ provider: 'codex', readiness: 'ready', models: [] })],
    ]),
  );
  await slow.whenChecked('codex');
  assert.equal(slow.status('codex')?.readiness, 'ready');
});

const codexSignedOut: ProviderStatus = { provider: 'codex', readiness: 'ready', models: [] };
const codexSignedIn: ProviderStatus = { ...codexSignedOut, accountLabel: 'ChatGPT Plus' };

test('a sign-in outlasts the catalog its signed-out check is still streaming', async () => {
  const streams: ((items: SkillInfo[]) => void)[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'codex',
        (_signal, publishItems) =>
          Promise.resolve(streams.push(publishItems) === 1 ? codexSignedOut : codexSignedIn),
      ],
    ]),
  );
  await probes.refresh();
  await probes.whenChecked('codex');
  streams[0]?.([]);
  assert.deepEqual(probes.status('codex'), codexSignedIn);
});

test('a check that a refresh replaces waits for the new answer', async () => {
  const answers: ((status: ProviderStatus) => void)[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      ['codex', () => new Promise((resolve) => answers.push(resolve))],
    ]),
  );
  const first = probes.refresh();
  answers[0]?.(codexSignedOut);
  await first;

  let checked = false;
  const check = probes.whenChecked('codex').then(() => {
    checked = true;
  });
  void probes.refresh();
  answers[1]?.(codexSignedOut);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(checked, false);
  answers[2]?.(codexSignedIn);
  await check;
  assert.deepEqual(probes.status('codex'), codexSignedIn);
});

test('a refresh during a round is answered by one fresh round after it', async () => {
  const answers: ((status: ProviderStatus) => void)[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'codex',
        () =>
          new Promise((resolve) => {
            answers.push(resolve);
          }),
      ],
    ]),
  );

  const first = probes.refresh();
  // Codex finishes installing while the first round still waits on the old answer.
  const afterInstall = probes.refresh();
  const alongside = probes.refresh();
  answers[0]?.({ provider: 'codex', readiness: 'missing', models: [] });
  await first;
  await new Promise<void>((resolve) => setImmediate(resolve));
  answers[1]?.({ provider: 'codex', readiness: 'ready', models: [] });
  await Promise.all([afterInstall, alongside]);
  assert.equal(probes.status('codex')?.readiness, 'ready');
  assert.equal(answers.length, 2);
});

test('shutdown drops the round a refresh queued', async () => {
  let probed = 0;
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'codex',
        (signal) => {
          probed += 1;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
        },
      ],
    ]),
  );

  const first = probes.refresh();
  const queued = probes.refresh();
  probes.cancel();
  await Promise.all([first, queued]);
  assert.equal(probed, 1);
});

test('model enrichment published after readiness replaces the announced catalog', async () => {
  let publishModels: ((models: ProviderStatus['models']) => void) | undefined;
  const announced: ProviderKind[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'devin',
        (_signal, _publishItems, publish) => {
          publishModels = publish;
          return Promise.resolve({ provider: 'devin', readiness: 'ready', models: [] });
        },
      ],
    ]),
    (provider) => announced.push(provider),
  );

  await probes.refresh();
  const models = [
    {
      id: 'swe-2-1-medium',
      displayName: 'SWE-2.1',
      isCustom: false,
      supportsFastMode: false,
      isDefault: true,
    },
  ];
  publishModels?.(models);
  assert.deepEqual(probes.status('devin')?.models, models);
  assert.deepEqual(announced, ['devin', 'devin']);
});

test('OpenCode rows published during probing ride on the readiness answer', async () => {
  const items: SkillInfo[] = [
    {
      provider: 'opencode',
      kind: 'command',
      name: 'review',
      description: 'Review code',
      execution: 'harness',
      location: 'builtin',
      filePath: 'opencode://command/review',
    },
  ];
  const models = [
    {
      id: 'openai/gpt-6.1-sol',
      displayName: 'GPT-6.1 Sol',
      isCustom: false,
      supportsFastMode: false,
      isDefault: true,
    },
  ];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'opencode',
        (_signal, publishItems, publishModels) => {
          publishItems(items);
          publishModels?.(models);
          return Promise.resolve({ provider: 'opencode', readiness: 'ready', models: [] });
        },
      ],
    ]),
  );

  await probes.refresh();
  assert.deepEqual(probes.status('opencode'), {
    provider: 'opencode',
    readiness: 'ready',
    models,
    items,
  });
});

test('startup probing waits for its delay, and explicit refresh supersedes the timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let probed = 0;
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'opencode',
        () => {
          probed += 1;
          return Promise.resolve({ provider: 'opencode', readiness: 'ready', models: [] });
        },
      ],
    ]),
  );

  probes.scheduleStartup(1_000);
  t.mock.timers.tick(999);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probed, 0);

  await probes.refresh();
  assert.equal(probed, 1);
  t.mock.timers.tick(1_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probed, 1);
});

test('startup probing skips in-flight and settled providers across reconnects', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let probed = 0;
  let answer: (status: ProviderStatus) => void = () => undefined;
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'opencode',
        () => {
          probed += 1;
          return new Promise((resolve) => {
            answer = resolve;
          });
        },
      ],
    ]),
  );
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  probes.scheduleStartup(1_000);
  t.mock.timers.tick(1_000);
  await flush();
  assert.equal(probed, 1);

  probes.scheduleStartup(1_000);
  t.mock.timers.tick(1_000);
  await flush();
  assert.equal(probed, 1, 'a reconnect must not queue behind its own full probe');

  answer({ provider: 'opencode', readiness: 'ready', models: [] });
  await flush();
  probes.scheduleStartup(1_000);
  t.mock.timers.tick(1_000);
  await flush();
  assert.equal(probed, 1, 'a reconnect must not reprobe a settled provider');
});

test('startup cancellation retires the deferred probe before it spawns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let probed = 0;
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'opencode',
        () => {
          probed += 1;
          return Promise.resolve({ provider: 'opencode', readiness: 'ready', models: [] });
        },
      ],
    ]),
  );

  probes.scheduleStartup(1_000);
  probes.cancel();
  t.mock.timers.tick(1_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(probed, 0);
});

test('cancel invalidates abort answers and closes later refreshes', async () => {
  let probed = 0;
  const announced: ProviderKind[] = [];
  const probes = new ProviderProbes(
    new Map<ProviderKind, ProviderProbe>([
      [
        'codex',
        (signal) => {
          probed += 1;
          return new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              resolve({ provider: 'codex', readiness: 'error', message: 'aborted', models: [] });
            });
          });
        },
      ],
    ]),
    (provider) => announced.push(provider),
  );

  const round = probes.refresh();
  probes.cancel();
  await round;
  assert.equal(probes.status('codex'), undefined);
  assert.deepEqual(announced, []);

  await probes.refresh();
  assert.equal(probed, 1, 'a canceled probe owner must not start new probes');
});
