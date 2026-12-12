import assert from 'node:assert/strict';
import test from 'node:test';
import { ACP_HARNESSES } from './acpAgents.js';

test('grok hides only its agent-host control plane and supervisor helpers', () => {
  const ignored = ACP_HARNESSES.grok.controlsHarnessProcess;
  assert.ok(ignored);
  const supervisor = [
    '/bin/sh -c \\012socket=$1',
    '\\012command -p cat || exit\\012command -p sleep "$stop_bound"',
    '\\012 grok-agent-host-supervisor /tmp/daemon.sock',
  ].join('');
  assert.equal(ignored(supervisor), 'self');
  assert.equal(
    ignored(
      '/runtime/node/bin/node --use-system-ca /runtime/host-dist/bin/xai-grok-agent-host.cjs --listen unix:///tmp/daemon.sock',
    ),
    'self',
  );
  assert.equal(
    ignored('/bin/sh -c \\012command -p cat || exit\\012command -p sleep "$stop_bound"'),
    true,
  );
  assert.equal(ignored('echo grok-agent-host-supervisor'), false);
  assert.equal(ignored('cat /runtime/host-dist/bin/xai-grok-agent-host.cjs'), false);
  assert.equal(
    ignored('/bin/zsh -c \\012command -p cat || exit\\012command -p sleep "$stop_bound"'),
    false,
  );
  assert.equal(ignored('/bin/zsh -c sleep 60'), false);
});

test('pi hides only its provider runtime row', () => {
  const ignored = ACP_HARNESSES.pi.controlsHarnessProcess;
  assert.ok(ignored);
  assert.equal(ignored('pi'), 'self');
  assert.equal(ignored('pi serve'), false);
  assert.equal(ignored('/bin/zsh -c sleep 60'), false);
});
