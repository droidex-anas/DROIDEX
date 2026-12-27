import test from 'node:test';
import assert from 'node:assert';
import { baseDescriptor, isWorktreeInUse, stripRemotePrefix } from './git';

test('stripRemotePrefix and baseDescriptor drop the longest matching remote, including slash-containing names', () => {
  assert.equal(stripRemotePrefix('origin/main', ['origin']), 'main');
  // a remote whose name itself contains a slash: strip the whole "foo/bar/"
  assert.equal(stripRemotePrefix('foo/bar/feature', ['foo/bar', 'origin']), 'feature');
  // prefer the longest matching remote when names overlap
  assert.equal(stripRemotePrefix('foo/bar/feature', ['foo', 'foo/bar']), 'feature');
  // local refs (no matching remote) and empty remote lists are returned as-is
  assert.equal(stripRemotePrefix('dev', ['origin']), 'dev');
  assert.equal(stripRemotePrefix('feature/x', ['origin']), 'feature/x');
  assert.equal(stripRemotePrefix('origin/main', []), 'origin/main');

  assert.deepEqual(
    baseDescriptor({ isRepo: true, base: 'origin/main', baseKind: 'remote', remotes: ['origin'] }),
    {
      ref: 'origin/main',
      shortName: 'main',
      kind: 'remote',
    },
  );
  // a slash-containing remote still resolves to the bare branch name
  assert.deepEqual(
    baseDescriptor({
      isRepo: true,
      base: 'foo/bar/main',
      baseKind: 'remote',
      remotes: ['foo/bar'],
    }),
    { ref: 'foo/bar/main', shortName: 'main', kind: 'remote' },
  );
  assert.deepEqual(baseDescriptor({ isRepo: true, base: 'dev', baseKind: 'local' }), {
    ref: 'dev',
    shortName: 'dev',
    kind: 'local',
  });
  assert.equal(baseDescriptor({ isRepo: true }), null);
  assert.equal(baseDescriptor(null), null);
});

test('isWorktreeInUse matches the root and subdirectories across path spellings, not sibling prefixes', () => {
  const wt = '/repo/.worktrees/feature';
  assert.equal(isWorktreeInUse(wt, [wt]), true);
  assert.equal(isWorktreeInUse(wt, ['/repo/.worktrees/feature/src']), true);
  // a sibling that merely shares the name prefix must not match
  assert.equal(isWorktreeInUse(wt, ['/repo/.worktrees/feature-2']), false);
  assert.equal(isWorktreeInUse(wt, []), false);
  assert.equal(isWorktreeInUse('', [wt]), false);
  // Separator, trailing-slash, and case differences still match.
  assert.equal(isWorktreeInUse('/repo/.worktrees/feature/', ['/repo/.worktrees/feature']), true);
  assert.equal(isWorktreeInUse('C:\\repo\\wt', ['C:/repo/wt/src']), true);
  assert.equal(isWorktreeInUse('/Repo/WT', ['/repo/wt']), true);
});
