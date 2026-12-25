import assert from 'node:assert/strict';
import test from 'node:test';

import { pickerTools, toolAvailable } from './utilityToolOptions';

test('a Remote client has no native browser, and a phone has no terminal or Canvas either', () => {
  const laptop = { phone: false, remote: false };
  assert.deepEqual(pickerTools(laptop), ['review', 'terminal', 'browser', 'files']);
  assert.deepEqual(pickerTools({ phone: false, remote: true }), ['review', 'terminal', 'files']);
  assert.deepEqual(pickerTools({ phone: true, remote: false }), ['review', 'files']);
  assert.deepEqual(pickerTools({ phone: true, remote: true }), ['review', 'files']);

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
