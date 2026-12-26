import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePrInboxContext } from './prWorkspaceCwd';

test('a bound repository that is no longer listed drops the selected number', () => {
  const inbox = resolvePrInboxContext({
    active: { cwd: '/repos/droid-control', workspaceKind: 'folder' },
    workspaceCwds: ['/repos/droid-control'],
    boundCwd: '/repos/gone',
    boundNumber: 4,
  });
  assert.equal(inbox.boundCwd, '/repos/droid-control');
  assert.equal(inbox.selectedNumber, null);
});
