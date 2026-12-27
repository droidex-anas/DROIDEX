import assert from 'node:assert/strict';
import test from 'node:test';

import type { McpServerInfo } from '@droidex/protocol';
import { everywhere, startTokens, tokenCount } from './mcpServers.js';

const base = { source: 'user', isManaged: false, status: 'connected' } as const;
const canvas: McpServerInfo = {
  ...base,
  name: 'droidex-canvas',
  owner: 'droidex',
  loads: [
    { harness: 'droid', enabled: true, startTokens: 190 },
    { harness: 'claude', enabled: false, startTokens: 404 },
  ],
};
const github: McpServerInfo = {
  ...base,
  name: 'github',
  owner: 'claude',
  loads: [{ harness: 'claude', enabled: true, startTokens: 904 }],
};

test('a total leaves out what is off and marks what it cannot count', () => {
  assert.deepEqual(startTokens([github, canvas], 'claude'), {
    now: 904,
    before: 1308,
    isComplete: true,
    isBaselineComplete: true,
  });
  const unsized: McpServerInfo = { ...github, loads: [{ harness: 'claude', enabled: true }] };
  const { now, isComplete } = startTokens([unsized, canvas], 'claude');
  assert.equal(tokenCount(now, { isComplete }), '≈ 0+');
});

test('everywhere includes only verified connections even when labels collide', () => {
  const one = { ...github, connectionId: 0 };
  const alias = { ...one, name: 'work', loads: [{ harness: 'codex' as const, enabled: true }] };
  const other = { ...one, connectionId: 1 };
  assert.deepEqual(
    everywhere([one, other, github, alias], one).map((place) => place.server.name),
    ['github', 'work'],
  );
  assert.deepEqual(
    everywhere([one, other, github, alias], github).map((place) => place.server),
    [github],
  );
});

test('the baseline excludes native disables and stays partial for an unknown switched-off cost', () => {
  const disabled = { ...github, status: 'disabled' as const };
  const off = { ...github, loads: [{ harness: 'claude' as const, enabled: false }] };
  assert.deepEqual(startTokens([disabled, off, canvas], 'claude'), {
    now: 0,
    before: 404,
    isComplete: true,
    isBaselineComplete: false,
  });
});
