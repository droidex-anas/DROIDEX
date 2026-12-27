import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProviderStatus, ProviderKind, SkillInfo } from '@droidex/protocol';

import { ProviderProbes, type ProviderProbe } from './providerProbes.js';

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
