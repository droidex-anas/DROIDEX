const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  managedCheckoutRoot,
  temporaryWorktreeOwnerSync,
  foreignOwnedTemporaryWorktree,
  temporaryWorktreeAdmissionBlocked,
} = require('./gitWorktrees.cjs');
const { instanceIdentity } = require('./instanceIdentity.cjs');

function temporaryCheckout() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'git-worktrees-ownership-'));
  const checkout = path.join(base, '.worktrees', 'task-name', path.basename(base));
  const gitdir = path.join(base, '.git', 'worktrees', 'task-name');
  fs.mkdirSync(checkout, { recursive: true });
  fs.mkdirSync(gitdir, { recursive: true });
  fs.writeFileSync(path.join(checkout, '.git'), `gitdir: ${gitdir}\n`);
  return {
    base,
    checkout,
    mark(owner) {
      fs.writeFileSync(path.join(gitdir, 'droidex-temporary'), `${owner}\n`);
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

test('managedCheckoutRoot derives the checkout root from the managed shape', () => {
  assert.equal(
    managedCheckoutRoot('/repo/.worktrees/task-name/repo/src/deep'),
    '/repo/.worktrees/task-name/repo',
  );
  assert.equal(
    managedCheckoutRoot('/repo/.worktrees/task-name/repo'),
    '/repo/.worktrees/task-name/repo',
  );
  assert.equal(managedCheckoutRoot('/repo/src'), null);
  assert.equal(managedCheckoutRoot('/repo/.worktrees/task-name'), null);
  assert.equal(
    managedCheckoutRoot('/outer/.worktrees/a/outer/.worktrees/b/outer/src'),
    '/outer/.worktrees/a/outer/.worktrees/b/outer',
    'nested checkouts resolve to their own root',
  );
});

test('foreign-owned temporary worktrees are fenced from this instance', () => {
  const t = temporaryCheckout();
  try {
    t.mark('11111111-2222-3333-4444-555555555555');
    assert.equal(foreignOwnedTemporaryWorktree(path.join(t.checkout, 'src')), true);
    assert.equal(temporaryWorktreeOwnerSync(t.checkout), '11111111-2222-3333-4444-555555555555');
  } finally {
    t.cleanup();
  }
});

test('own and ownerless temporary worktrees are not foreign', () => {
  const t = temporaryCheckout();
  try {
    t.mark(instanceIdentity());
    assert.equal(foreignOwnedTemporaryWorktree(t.checkout), false);
    t.mark('1');
    assert.equal(foreignOwnedTemporaryWorktree(t.checkout), false);
    assert.equal(temporaryWorktreeOwnerSync(t.checkout), null);
  } finally {
    t.cleanup();
  }
});

test('missing or malformed metadata is not foreign-owned', () => {
  const t = temporaryCheckout();
  try {
    assert.equal(foreignOwnedTemporaryWorktree(t.checkout), false);
    fs.rmSync(path.join(t.checkout, '.git'));
    assert.equal(foreignOwnedTemporaryWorktree(t.checkout), false);
  } finally {
    t.cleanup();
  }
});

test('permanent worktree layouts and colliding subfolders do not refuse admission', () => {
  const t = temporaryCheckout();
  try {
    // A permanent named worktree at .worktrees/feature with a subfolder named
    // after the repository: the shape matches a temporary boundary, but the
    // walk up finds the permanent checkout metadata first.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'permanent-layout-'));
    const repoBase = path.basename(base);
    const permanent = path.join(base, '.worktrees', 'feature');
    const colliding = path.join(permanent, repoBase);
    fs.mkdirSync(colliding, { recursive: true });
    fs.writeFileSync(
      path.join(permanent, '.git'),
      `gitdir: ${path.join(base, '.git', 'worktrees', 'feature')}\n`,
    );
    try {
      assert.equal(temporaryWorktreeAdmissionBlocked(path.join(colliding, 'src')), false);
      assert.equal(temporaryWorktreeAdmissionBlocked(path.join(permanent, 'src')), false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  } finally {
    t.cleanup();
  }
});

test('admission refusal is continuous while deletion can still be in flight', () => {
  const t = temporaryCheckout();
  try {
    t.mark('11111111-2222-3333-4444-555555555555');
    assert.equal(temporaryWorktreeAdmissionBlocked(t.checkout), true, 'foreign-owned refuses');

    t.mark(instanceIdentity());
    assert.equal(temporaryWorktreeAdmissionBlocked(t.checkout), false, 'own checkout opens');

    // Git unlinks the .git pointer mid-deletion while the tree still exists:
    // refusal must survive the handoff from owned to unreadable metadata.
    fs.rmSync(path.join(t.checkout, '.git'));
    assert.equal(temporaryWorktreeAdmissionBlocked(t.checkout), true, 'detached metadata refuses');

    // Once the tree is gone nothing can be deleted underneath new work.
    fs.rmSync(t.checkout, { recursive: true, force: true });
    assert.equal(
      temporaryWorktreeAdmissionBlocked(t.checkout),
      false,
      'a gone tree cannot be a target',
    );
  } finally {
    t.cleanup();
  }
});

test('a nested temporary boundary stands on its own evidence, not the enclosing anchor', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nested-boundary-'));
  try {
    // A temporary worktree created from inside a permanent checkout:
    // .worktrees/permanent is the outer checkout, and the nested repository
    // root's own temporary lives at .worktrees/permanent/.worktrees/task/permanent.
    const permanent = path.join(base, '.worktrees', 'permanent');
    fs.mkdirSync(permanent, { recursive: true });
    fs.writeFileSync(
      path.join(permanent, '.git'),
      `gitdir: ${path.join(base, '.git', 'worktrees', 'permanent')}\n`,
    );
    const nested = path.join(permanent, '.worktrees', 'task', 'permanent');
    const nestedGitdir = path.join(permanent, '.git-admin', 'task');
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(nestedGitdir, { recursive: true });
    fs.writeFileSync(path.join(nested, '.git'), `gitdir: ${nestedGitdir}\n`);
    fs.writeFileSync(
      path.join(nestedGitdir, 'droidex-temporary'),
      '11111111-2222-3333-4444-555555555555\n',
    );
    const inner = path.join(nested, 'src');
    fs.mkdirSync(inner, { recursive: true });

    assert.equal(temporaryWorktreeAdmissionBlocked(inner), true, 'foreign nested refuses');

    // Mid-deletion the inner `.git` is gone while the tree remains: the
    // outer permanent anchor must not clear the inner boundary's evidence.
    fs.rmSync(path.join(nested, '.git'));
    assert.equal(
      temporaryWorktreeAdmissionBlocked(inner),
      true,
      'mid-deletion refusal survives the enclosing anchor',
    );

    // With the nested tree fully gone nothing can be deleted underneath.
    fs.rmSync(path.join(permanent, '.worktrees'), { recursive: true, force: true });
    assert.equal(temporaryWorktreeAdmissionBlocked(inner), false, 'gone nested tree opens');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
