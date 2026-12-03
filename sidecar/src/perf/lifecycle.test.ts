import assert from 'node:assert/strict';
import test from 'node:test';

import { runSoak } from './lifecycle.js';
import { ReplayFactoryRuntime } from './replayRuntime.js';
import { resolveScenario } from './scenario.js';

test('soak create/close returns live primary sessions to zero', async () => {
  const report = await runSoak(
    resolveScenario('soak', {
      soakCycles: 3,
    }),
  );
  assert.equal(report.scenario.kind, 'soak');
  assert.equal(report.sidecar.resources?.livePrimarySessions, 0);
  assert.equal(
    report.gates.results.find((result) => result.id === 'sidecar.livePrimarySessions')?.status,
    'pass',
  );
});

test('a closed replay session releases its slot without reusing the index', async () => {
  const runtime = new ReplayFactoryRuntime(new Map(), {
    onYield: () => undefined,
    onTurnSettled: () => undefined,
  });
  const options = { cwd: '/repo', interactionMode: 'auto' as const };
  const first = await runtime.createSession(options);
  assert.equal(runtime.sessionByIndex(0), first);

  await first.close();

  assert.equal(runtime.sessionByIndex(0), undefined);
  const loaded = await runtime.loadSession(first.sessionId);
  await loaded.close();
  const second = await runtime.createSession(options);
  assert.equal(runtime.sessionByIndex(0), undefined);
  assert.equal(runtime.sessionByIndex(1), second);
});
