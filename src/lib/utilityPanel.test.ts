import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openUtilityTool,
  terminalTabIds,
  updateUtilityTab,
  utilityTerminalCwds,
} from './utilityPanel';

test('running terminal tabs pin their worktree and terminal cleanup retains every session terminal tab in order', () => {
  let panel = openUtilityTool(undefined, 'terminal', () => 'terminal', {
    cwd: '/repo/original-worktree',
  });
  panel = updateUtilityTab(panel, 'terminal', { terminalId: 'pty-1' });
  assert.deepEqual(utilityTerminalCwds({ session: panel }, { session: '/repo/new-worktree' }), [
    '/repo/original-worktree',
  ]);

  assert.equal(terminalTabIds({}), '');
  assert.equal(
    terminalTabIds({
      first: {
        open: false,
        activeTabId: null,
        tabs: [
          { id: 'files', tool: 'files', label: 'Files' },
          { id: 'terminal-a', tool: 'terminal', label: 'Terminal' },
        ],
      },
      second: {
        open: true,
        activeTabId: 'terminal-b',
        tabs: [{ id: 'terminal-b', tool: 'terminal', label: 'Terminal' }],
      },
    }),
    'terminal-a\nterminal-b',
  );
});
