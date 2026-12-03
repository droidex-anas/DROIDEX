const test = require('node:test');
const assert = require('node:assert');
const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { worktreeCleanupSafety } = require('./gitEnvironment.cjs');

const repos = [];

function git(dir, args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: dir }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout));
    });
  });
}

async function makeRepo() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'droid-git-environment-'));
  repos.push(dir);
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test']);
  await git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

test.after(async () => {
  await Promise.all(repos.map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

test('head integration requires every commit to be reachable from the default remote ref', async () => {
  const dir = await makeRepo();
  await fsp.writeFile(path.join(dir, 'seed.txt'), 'seed\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'init']);
  const base = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  await git(dir, ['remote', 'add', 'origin', path.join(dir, 'missing-remote.git')]);
  await git(dir, ['update-ref', 'refs/remotes/origin/main', base]);

  assert.deepEqual(await worktreeCleanupSafety(dir), {
    clean: true,
    integrated: true,
    ignoredFiles: 'none',
  });

  await fsp.writeFile(path.join(dir, 'work.txt'), 'unmerged\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'work']);
  assert.equal((await worktreeCleanupSafety(dir)).integrated, false);

  await git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  assert.equal((await worktreeCleanupSafety(dir)).integrated, true);
});

test('local-only repositories prove integration against their principal local branch', async () => {
  const dir = await makeRepo();
  await fsp.writeFile(path.join(dir, 'seed.txt'), 'seed\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'init']);
  await git(dir, ['branch', '-M', 'main']);
  await git(dir, ['checkout', '-q', '--detach', 'HEAD']);

  assert.equal((await worktreeCleanupSafety(dir)).integrated, true);

  await fsp.writeFile(path.join(dir, 'work.txt'), 'unmerged\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'work']);
  assert.equal((await worktreeCleanupSafety(dir)).integrated, false);
});

test('cleanup safety applies inside a linked detached worktree', async () => {
  const dir = await makeRepo();
  await fsp.writeFile(path.join(dir, 'seed.txt'), 'seed\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'init']);
  await git(dir, ['branch', '-M', 'main']);
  const worktree = path.join(dir, 'linked-checkout');
  await git(dir, ['worktree', 'add', '--detach', worktree, 'HEAD']);

  assert.deepEqual(await worktreeCleanupSafety(worktree), {
    clean: true,
    integrated: true,
    ignoredFiles: 'none',
  });

  await fsp.writeFile(path.join(worktree, 'scratch.txt'), 'scratch\n');
  assert.equal((await worktreeCleanupSafety(worktree)).clean, false);
  await fsp.rm(path.join(worktree, 'scratch.txt'));

  await fsp.writeFile(path.join(worktree, 'work.txt'), 'unmerged\n');
  await git(worktree, ['add', '.']);
  await git(worktree, ['commit', '-qm', 'work']);
  assert.equal((await worktreeCleanupSafety(worktree)).integrated, false);
});

test('ignored files are unsafe unless they are conventional generated output', async () => {
  const dir = await makeRepo();
  await fsp.writeFile(path.join(dir, '.gitignore'), '.env\nnode_modules/\n');
  await fsp.writeFile(path.join(dir, 'seed.txt'), 'seed\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'init']);

  assert.equal((await worktreeCleanupSafety(dir)).ignoredFiles, 'none');

  await fsp.writeFile(path.join(dir, '.env'), 'TOKEN=local\n');
  assert.equal((await worktreeCleanupSafety(dir)).ignoredFiles, 'unsafe');

  await fsp.rm(path.join(dir, '.env'));
  await fsp.mkdir(path.join(dir, 'node_modules', 'package'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'node_modules', 'package', 'index.js'), 'x\n');
  assert.equal((await worktreeCleanupSafety(dir)).ignoredFiles, 'disposable');

  await fsp.writeFile(path.join(dir, '.env'), 'TOKEN=local\n');
  assert.equal((await worktreeCleanupSafety(dir)).ignoredFiles, 'unsafe');
});

test('generated-looking ignored files are not disposable merely because of their name', async () => {
  const dir = await makeRepo();
  await fsp.writeFile(path.join(dir, '.gitignore'), 'private/build\nbuild/.env\n');
  await fsp.writeFile(path.join(dir, 'seed.txt'), 'seed\n');
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', 'init']);

  await fsp.mkdir(path.join(dir, 'private'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'private', 'build'), 'local notes\n');
  assert.equal((await worktreeCleanupSafety(dir)).ignoredFiles, 'unsafe');

  await fsp.rm(path.join(dir, 'private'), { recursive: true, force: true });
  await fsp.mkdir(path.join(dir, 'build'));
  await fsp.writeFile(path.join(dir, 'build', '.env'), 'TOKEN=local\n');
  assert.equal((await worktreeCleanupSafety(dir)).ignoredFiles, 'unsafe');
});
