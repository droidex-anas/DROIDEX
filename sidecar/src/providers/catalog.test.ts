import assert from 'node:assert/strict';
import test from 'node:test';

import { droidCommandItems } from './catalog.js';

test('droid commands map to harness command entries with their argument hints', () => {
  const items = droidCommandItems([
    { name: 'review-pr', description: 'Review the current PR', argumentHint: '<pr-number>' },
    { name: 'verify', description: 'Run the verification suite' },
  ]);

  assert.deepEqual(items, [
    {
      provider: 'droid',
      kind: 'command',
      name: 'review-pr',
      description: 'Review the current PR',
      scope: 'user',
      argumentHint: '<pr-number>',
      execution: 'harness',
      location: 'personal',
      filePath: 'droid://command/review-pr',
      enabled: true,
      userInvocable: true,
    },
    {
      provider: 'droid',
      kind: 'command',
      name: 'verify',
      description: 'Run the verification suite',
      scope: 'user',
      execution: 'harness',
      location: 'personal',
      filePath: 'droid://command/verify',
      enabled: true,
      userInvocable: true,
    },
  ]);
});

// The composer intercepts these before a prompt ever reaches the harness, so
// offering a custom command under one of their names would insert text that
// can never execute.
test('droid commands named like client-owned commands are filtered out', () => {
  const items = droidCommandItems([
    { name: 'compact', description: 'custom compaction' },
    { name: 'usage', description: 'custom usage switch' },
    { name: 'side', description: 'custom side chat' },
    { name: 'deploy', description: 'Ship the release' },
  ]);

  assert.deepEqual(
    items.map((item) => item.name),
    ['deploy'],
  );
});

// Droid has no client fast mode, so the composer never intercepts `/fast` and
// a custom command under that name really does execute in the harness.
test('a custom droid fast command is offered', () => {
  assert.equal(droidCommandItems([{ name: 'fast', description: 'Custom template' }]).length, 1);
});
