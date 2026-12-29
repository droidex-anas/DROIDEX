import assert from 'node:assert/strict';
import test from 'node:test';

import { harnessStatus } from './agents';

test('OpenCode is ready without an account label when its probe succeeds', () => {
  const status = harnessStatus(
    { provider: 'opencode', readiness: 'ready', version: '2.6.7', models: [] },
    undefined,
  );
  assert.deepEqual(status, { state: 'ready', install: { version: '2.6.7' } });
});

test('an explicit OpenCode authentication failure still requires sign-in', () => {
  const status = harnessStatus(
    { provider: 'opencode', readiness: 'unauthenticated', models: [] },
    undefined,
  );
  assert.deepEqual(status, { state: 'signin', install: {}, canRun: false });
});

test('Codex without a reported account still offers optional sign-in for gateway users', () => {
  const status = harnessStatus({ provider: 'codex', readiness: 'ready', models: [] }, undefined);
  assert.deepEqual(status, { state: 'signin', install: {}, canRun: true });
});
