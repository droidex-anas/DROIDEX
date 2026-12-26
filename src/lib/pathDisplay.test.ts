import test from 'node:test';
import assert from 'node:assert/strict';
import { relativeWorkspaceFilePath } from './pathDisplay';

test('relativeWorkspaceFilePath keeps previews inside the session folder, accepting relative and absolute descendants', () => {
  assert.equal(relativeWorkspaceFilePath('src/app.ts', '/repo'), 'src/app.ts');
  assert.equal(relativeWorkspaceFilePath('./src/app.ts', '/repo'), 'src/app.ts');

  for (const file of [
    '../shared/foo.ts',
    '/repository/file.ts',
    '/etc/passwd',
    'src/../../outside.ts',
  ]) {
    assert.throws(() => relativeWorkspaceFilePath(file, '/repo'), /outside/);
  }
  assert.throws(() => relativeWorkspaceFilePath('file.ts', ''), /required/);

  assert.equal(relativeWorkspaceFilePath('/repo/src/app.ts', '/repo'), 'src/app.ts');
  assert.equal(relativeWorkspaceFilePath('etc/hosts', '/'), 'etc/hosts');
  assert.equal(relativeWorkspaceFilePath('C:/Repo/src/app.ts', 'c:/repo'), 'src/app.ts');
  // Whitespace in directory and file names is preserved.
  assert.equal(relativeWorkspaceFilePath('/repo / file ', '/repo '), ' file ');
  assert.equal(relativeWorkspaceFilePath(' file ', '/repo '), ' file ');
});
