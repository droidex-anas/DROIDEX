import assert from 'node:assert/strict';
import test from 'node:test';

import { pickerTools, toolAvailable } from './utilityToolOptions';

test('a Remote client has no native browser, and a phone has no terminal or Canvas either', () => {
  const laptop = { phone: false, remote: false };
  const picked = (target: { phone: boolean; remote: boolean }) =>
    [...pickerTools(target, true)].sort();
  assert.deepEqual(picked(laptop), [
    'browser',
    'document',
    'files',
    'review',
    'simulator',
    'terminal',
  ]);
  assert.deepEqual(picked({ phone: false, remote: true }), [
    'document',
    'files',
    'review',
    'terminal',
  ]);
  assert.deepEqual(picked({ phone: true, remote: false }), ['document', 'files', 'review']);
  assert.deepEqual(picked({ phone: true, remote: true }), ['document', 'files', 'review']);

  // A Canvas or terminal tab the store already holds is not shown on a phone.
  const phone = { phone: true, remote: true };
  assert.equal(toolAvailable('canvas', phone), false);
  assert.equal(toolAvailable('terminal', phone), false);
  assert.equal(toolAvailable('canvas', laptop), true);
  for (const tool of [
    'files',
    'review',
    'agents',
    'threads',
    'background',
    'pull-request',
  ] as const) {
    assert.equal(toolAvailable(tool, phone), true);
  }
});
