import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveNewChatCwd } from './workspaces';

test('resolveNewChatCwd follows the active session workspace, using the draft only with no selection', () => {
  const cases: Array<
    [string, Parameters<typeof resolveNewChatCwd>[0], { cwd: string } | null, string]
  > = [
    [
      'active folder',
      { cwd: '/repo/droid-control', workspaceKind: 'folder' },
      { cwd: '' },
      '/repo/droid-control',
    ],
    [
      'active folder beats a stale draft',
      { cwd: '/repo/droid-control', workspaceKind: 'folder' },
      { cwd: '/repo/stale' },
      '/repo/droid-control',
    ],
    [
      'folder-less active chat ignores a leftover draft',
      { cwd: '', workspaceKind: 'none' },
      { cwd: '/repo/stale' },
      '',
    ],
    ['folder-less active chat with no draft', { cwd: '', workspaceKind: 'none' }, null, ''],
    ['missing cwd still means no workspace', { workspaceKind: 'none' }, { cwd: '/repo/stale' }, ''],
    ['null cwd still means no workspace', { cwd: null }, { cwd: '/repo/stale' }, ''],
    ['no selection uses the draft', null, { cwd: '/repo/draft' }, '/repo/draft'],
    ['no selection and an empty draft', undefined, { cwd: '' }, ''],
    ['nothing at all', null, null, ''],
  ];
  for (const [why, active, draft, expected] of cases) {
    assert.equal(resolveNewChatCwd(active, draft), expected, why);
  }
});
