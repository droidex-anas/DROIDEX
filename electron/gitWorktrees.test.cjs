const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createWorktree,
  removeFinishedWorktree,
  removeTemporaryWorktree,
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

test('foreign-owned temporary worktrees are fenced from this instance', () => {
  const t = temporaryCheckout();
  try {
    t.mark('11111111-2222-3333-4444-555555555555');
    assert.equal(temporaryWorktreeAdmissionBlocked(path.join(t.checkout, 'src')), true);
    assert.equal(temporaryWorktreeAdmissionBlocked(t.checkout), true);
  } finally {
    t.cleanup();
  }
});

test('own and ownerless temporary worktrees are not foreign', () => {
  const t = temporaryCheckout();
  try {
    t.mark(instanceIdentity());
    assert.equal(temporaryWorktreeAdmissionBlocked(path.join(t.checkout, 'src')), false);
    fs.rmSync(path.join(t.checkout, '.git', '..', 'droidex-temporary'), { force: true });
  } finally {
    t.cleanup();
  }
});

test('missing or malformed metadata is not foreign-owned', () => {
  const t = temporaryCheckout();
  try {
    assert.equal(temporaryWorktreeAdmissionBlocked(t.checkout), false, 'unmarked opens');
    t.mark('not-a-uuid');
    assert.equal(temporaryWorktreeAdmissionBlocked(t.checkout), false, 'malformed opens');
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

test('a temporary worktree never nests inside a persistent worktree of the same name', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-worktrees-names-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.email=t@example.com',
    '-c',
    'user.name=T',
    'commit',
    '--allow-empty',
    '-qm',
    'init',
  );
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const persistent = await createWorktree(root, { branch: 'task', base: 'HEAD', newBranch: true });
  assert.equal(persistent.ok, true);

  const temporary = await createWorktree(root, {
    detached: true,
    name: 'task',
    base: 'origin/main',
  });
  assert.equal(temporary.path, path.join(root, '.worktrees', 'task-2', path.basename(root)));

  // A custom location can still place one there; cleanup then never removes it.
  const nested = await createWorktree(root, {
    detached: true,
    name: 'nested',
    base: 'origin/main',
    location: path.join(persistent.path, path.basename(root)),
  });
  assert.equal(nested.ok, true);
  const refused = await removeTemporaryWorktree(root, nested.path, () => {
    assert.fail('a nested temporary must be refused before admission commits');
  });
  assert.equal(refused.reason, 'unsafe');
  assert.equal(fs.statSync(nested.path).isDirectory(), true);
});

test('a finished worktree goes and its branch stays, while one with work Git does not keep is left alone', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-worktrees-finished-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'DROIDEX Test');
  git(root, 'config', 'user.email', 'test@droidex.local');
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\nnode_modules/\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'init');
  const worktree = (name, ...branch) => {
    const target = path.join(root, '.worktrees', name);
    git(root, 'worktree', 'add', ...branch, target);
    return target;
  };
  const commit = (target) => {
    fs.writeFileSync(path.join(target, 'work.txt'), 'work');
    git(target, 'add', '.');
    git(target, 'commit', '-m', 'work');
  };
  const done = worktree('done', '-b', 'done');
  commit(done);
  fs.mkdirSync(path.join(done, 'node_modules'));
  fs.writeFileSync(path.join(done, 'node_modules', 'package.js'), '');
  const dirty = worktree('dirty', '-b', 'dirty');
  fs.writeFileSync(path.join(dirty, 'draft.txt'), 'draft');
  const secret = worktree('secret', '-b', 'secret');
  fs.writeFileSync(path.join(secret, '.env'), 'KEY=1');
  const loose = worktree('loose', '--detach');
  commit(loose);

  const noProcesses = () => Promise.resolve(true);
  for (const kept of [root, dirty, secret, loose]) {
    const refused = await removeFinishedWorktree(
      root,
      kept,
      () => {
        assert.fail('nothing may commit to a removal that would lose work');
      },
      noProcesses,
    );
    assert.equal(refused.ok, false);
    assert.equal(fs.existsSync(kept), true);
  }
  const locksIt = () => {
    git(root, 'worktree', 'lock', done);
    return Promise.resolve(true);
  };
  assert.equal((await removeFinishedWorktree(root, done, undefined, locksIt)).ok, false);
  git(root, 'worktree', 'unlock', done);
  assert.equal((await removeFinishedWorktree(root, done, undefined, noProcesses)).ok, true);
  assert.equal(fs.existsSync(done), false);
  git(root, 'rev-parse', '--verify', 'done');
});
