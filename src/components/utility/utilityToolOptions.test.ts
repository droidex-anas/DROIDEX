import assert from 'node:assert/strict';
import test from 'node:test';

import {
  UTILITY_TOOL_OPTIONS,
  pickerTools,
  toolAvailable,
  utilityToolOption,
} from './utilityToolOptions';

test('the picker offers the tools every chat has, and Canvas is not one of them', () => {
  assert.deepEqual(
    UTILITY_TOOL_OPTIONS.map((option) => option.tool),
    ['review', 'terminal', 'browser', 'files'],
  );

  // Canvas opens from an artifact card or the design entry point, so it still
  // needs a label and an icon for the tab strip without being offered here.
  assert.equal(utilityToolOption('canvas').label, 'Canvas');
  for (const tool of ['canvas', 'agents', 'threads', 'background', 'side'] as const) {
    assert.equal(utilityToolOption(tool).tool, tool);
  }
});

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
