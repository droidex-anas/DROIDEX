import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openUtilityTool,
  persistUtilityPanels,
  sanitizeUtilityPanels,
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

test('the open Files pane moves to the file and line asked for, and forgets the line with the file', () => {
  const open = (
    panel: ReturnType<typeof openUtilityTool> | undefined,
    filePath: string,
    line?: number,
  ) =>
    openUtilityTool(panel, 'files', () => 'files', {
      filePath,
      fileLine: line === undefined ? undefined : { line },
    });
  const first = open(undefined, 'App.swift', 261);
  const again = open(first, 'App.swift', 261);
  assert.notEqual(again.tabs[0].fileLine, first.tabs[0].fileLine);
  assert.equal(open(again, 'App.swift', 12).tabs[0].fileLine?.line, 12);

  const other = open(again, 'Other.swift');
  assert.equal(other.tabs[0].filePath, 'Other.swift');
  assert.equal(other.tabs[0].fileLine, null);
  const picked = updateUtilityTab(again, 'files', { filePath: 'Other.swift' });
  assert.equal(picked.tabs[0].fileLine, undefined);

  const restored = sanitizeUtilityPanels(persistUtilityPanels({ session: again }));
  assert.deepEqual(restored.session.tabs, [
    { id: 'files', tool: 'files', label: 'Files', filePath: 'App.swift' },
  ]);
});
