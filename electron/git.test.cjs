const test = require('node:test');
const assert = require('node:assert');
const { execFile } = require('node:child_process');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { validBranchName } = require('./gitBranches.cjs');
const { adoptTurnBaseline, diffFiles, fileDiff, markTurnStart } = require('./gitDiff.cjs');
const { matchRemote } = require('./gitEnvironment.cjs');
const { isWithin } = require('./gitRepository.cjs');
const {
  createWorktree,
  removeWorktree,
  removeTemporaryWorktree,
  sanitizeSegment,
} = require('./gitWorktrees.cjs');

// Integration tests for the last_turn review scope, driven through the Git
// modules against real scratch repositories. Each scenario gets its own
// repo: the untracked-file scan is TTL-cached per repo root, so reusing one
// repo across scenarios could serve a stale scan.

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
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'droid-git-test-'));
  repos.push(dir);
  await git(dir, ['init', '-q']);
  await git(dir, ['config', 'user.email', 'test@example.com']);
  await git(dir, ['config', 'user.name', 'Test']);
  await git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

async function write(dir, rel, content) {
  await fsp.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await fsp.writeFile(path.join(dir, rel), content);
}

async function commitAll(dir, message) {
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-qm', message]);
}

const pathsOf = (res) => res.files.map((f) => f.path);

test.after(async () => {
  await Promise.all(repos.map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

test('concurrent first turns adopt separate client baselines', async () => {
  const dir = await makeRepo();
  await write(dir, 'seed.txt', 'seed\n');
  await commitAll(dir, 'init');

  await markTurnStart(dir, 'client-a');
  await write(dir, 'a.txt', 'a\n');
  await markTurnStart(dir, 'client-b');
  await write(dir, 'b.txt', 'b\n');

  assert.deepEqual(await adoptTurnBaseline(dir, 'client-a', 'session-a'), { ok: true });
  assert.deepEqual(await adoptTurnBaseline(dir, 'client-b', 'session-b'), { ok: true });
  assert.deepEqual(
    pathsOf(await diffFiles(dir, { mode: 'last_turn', appSessionId: 'session-a' })),
    ['a.txt', 'b.txt'],
  );
  assert.deepEqual(
    pathsOf(await diffFiles(dir, { mode: 'last_turn', appSessionId: 'session-b' })),
    ['b.txt'],
  );

  // Adoption moves rather than copies the provisional entry.
  assert.deepEqual(await adoptTurnBaseline(dir, 'client-a', 'session-c'), { ok: false });
});

test('last_turn excludes pre-turn working-tree edits in an unborn repo', async () => {
  const dir = await makeRepo();
  const file = 'notes.txt';
  await git(dir, ['config', 'core.splitIndex', 'true']);
  await git(dir, ['config', 'core.autocrlf', 'true']);
  await git(dir, ['config', 'core.safecrlf', 'true']);
  await write(dir, file, 'staged\r\n');
  await git(dir, ['add', '--', file]);
  await write(dir, file, 'staged\r\npre-turn\n');
  const indexPath = path.join(dir, '.git', 'index');
  const indexBefore = await fsp.readFile(indexPath);
  const options = { mode: 'last_turn', appSessionId: 'session-a' };

  assert.equal((await markTurnStart(dir, options.appSessionId)).ok, true);
  const indexAfter = await fsp.readFile(indexPath);
  assert.deepEqual((await diffFiles(dir, options)).files, []);
  assert.equal((await fileDiff(dir, { ...options, path: file })).diff, '');
  assert.ok(indexBefore.equals(indexAfter), 'turn marker rewrote the index');
  await assert.rejects(git(dir, ['rev-parse', '--verify', 'HEAD']));
  assert.equal(await fsp.readFile(path.join(dir, file), 'utf8'), 'staged\r\npre-turn\n');

  await write(dir, file, 'staged\r\npre-turn\nin-turn\n');
  const checkTurnEdit = async () => {
    const { files } = await diffFiles(dir, options);
    assert.deepEqual(
      files.map(({ path, status, additions, deletions }) => ({
        path,
        status,
        additions,
        deletions,
      })),
      [{ path: file, status: 'modified', additions: 1, deletions: 0 }],
    );
    const { diff } = await fileDiff(dir, { ...options, path: file });
    assert.match(diff, /^\+in-turn$/m);
    assert.doesNotMatch(diff, /^\+pre-turn$/m);
  };
  await checkTurnEdit();
  await write(dir, file, 'staged\r\npre-turn\r\nin-turn\r\n');
  await commitAll(dir, 'initial commit');
  await checkTurnEdit();
});

test('detached worktree names cannot escape the default worktree directory', async () => {
  const dir = await makeRepo();
  await write(dir, 'seed.txt', 'seed\n');
  await commitAll(dir, 'init');

  const created = await createWorktree(dir, {
    detached: true,
    base: 'HEAD',
    name: '..',
  });

  assert.equal(created.ok, false);
  assert.equal(created.reason, 'invalid_name');
});

test('dirty worktree removal requires force and still keeps an unmerged branch', async () => {
  const root = await makeRepo();
  await write(root, 'base.txt', 'base\n');
  await commitAll(root, 'base');
  const created = await createWorktree(root, {
    branch: 'dirty-feature',
    base: 'HEAD',
    newBranch: true,
  });
  assert.equal(created.ok, true);
  await write(created.path, 'feature.txt', 'committed feature\n');
  await commitAll(created.path, 'feature');
  await write(created.path, 'unsaved.txt', 'do not discard without confirmation\n');

  const blocked = await removeWorktree(root, {
    path: created.path,
    deleteBranch: true,
  });
  assert.equal(blocked.ok, false);
  assert.equal(
    (await fsp.readFile(path.join(created.path, 'unsaved.txt'), 'utf8')).trim(),
    'do not discard without confirmation',
  );

  const removed = await removeWorktree(root, {
    path: created.path,
    deleteBranch: true,
    force: true,
  });
  assert.equal(removed.ok, true);
  assert.equal(removed.branchDeleted, false);
  assert.equal((await git(root, ['branch', '--list', 'dirty-feature'])).trim(), 'dirty-feature');
});

for (const mode of ['uncommitted', 'staged', 'commit']) {
  test(`${mode} fingerprints track same-count scoped changes and stay stable on idle reads`, async () => {
    const dir = await makeRepo();
    await write(dir, 'example.txt', 'original\n');
    await commitAll(dir, 'base');
    await write(dir, 'example.txt', 'change-A\n');
    if (mode === 'staged') await git(dir, ['add', 'example.txt']);
    if (mode === 'commit') await commitAll(dir, 'change A');
    const options = { mode };
    const first = (await diffFiles(dir, options)).files.find((file) => file.path === 'example.txt');
    assert.ok(first?.fingerprint);
    assert.deepEqual(
      (await diffFiles(dir, options)).files.find((file) => file.path === 'example.txt'),
      first,
    );
    await write(dir, 'example.txt', 'change-B-extra\n');
    if (mode !== 'uncommitted') {
      const unstaged = (await diffFiles(dir, options)).files.find(
        (file) => file.path === 'example.txt',
      );
      assert.equal(
        unstaged.fingerprint,
        first.fingerprint,
        'unstaged edits must not invalidate immutable scopes',
      );
      assert.notEqual(
        unstaged.diskFingerprint,
        first.diskFingerprint,
        'current-file previews still track the edited worktree bytes',
      );
      if (mode === 'staged') await git(dir, ['add', 'example.txt']);
      else await commitAll(dir, 'change B');
    }
    const next = (await diffFiles(dir, options)).files.find((file) => file.path === 'example.txt');
    assert.equal(next.additions, first.additions);
    assert.equal(next.deletions, first.deletions);
    assert.notEqual(next.fingerprint, first.fingerprint);
    assert.match((await fileDiff(dir, { ...options, path: 'example.txt' })).diff, /\+change-B/);
  });
}

test('fileDiff rejects a Git failure instead of reporting a successful empty patch', async () => {
  const dir = await makeRepo();
  await write(dir, 'example.txt', 'original\n');
  await write(dir, '.gitattributes', 'example.txt diff=broken\n');
  await commitAll(dir, 'base');
  await git(dir, ['config', 'diff.broken.command', `"${process.execPath}" -e "process.exit(2)"`]);
  await write(dir, 'example.txt', 'changed\n');
  await assert.rejects(fileDiff(dir, { mode: 'unstaged', path: 'example.txt' }), /Command failed/);
});

test('diffFiles rejects a Git failure instead of reporting no changes', async () => {
  const dir = await makeRepo();
  for (const mode of ['commit', 'last_turn', 'unstaged'])
    assert.deepEqual((await diffFiles(dir, { mode })).files, [], `${mode} without commits`);
  await write(dir, 'example.txt', 'original\n');
  await commitAll(dir, 'base');
  await write(dir, '.git/index', 'broken');
  await assert.rejects(diffFiles(dir, { mode: 'unstaged' }), /index file/);
});

test('validBranchName accepts normal names and rejects option-like or malformed ones', () => {
  for (const name of ['main', 'feature/foo', 'fix/issue-27/part.2', 'v1.0', 'HEAD-2']) {
    assert.equal(validBranchName(name), true, name);
  }
  const bad = [
    null,
    undefined,
    '',
    42,
    '-D', // leading dash would be parsed as a git option
    '--force',
    '@',
    'a..b',
    'a@{1}',
    'name.',
    'a b',
    'a\tb',
    'a\nb',
    'a~1',
    'a^b',
    'a:b',
    'a?b',
    'a*b',
    'a[b',
    'a\\b',
    'a\x00b',
    'a\x1fb',
    'a\x7fb',
    '/leading',
    'trailing/',
    'a//b',
    '.hidden',
    'nested/.hidden',
    'name.lock',
    'nested/name.lock/x',
  ];
  for (const name of bad) {
    assert.equal(validBranchName(name), false, String(name));
  }
});

test('sanitizeSegment collapses unsafe characters and trims dashes', () => {
  assert.equal(sanitizeSegment('feature/foo bar'), 'feature-foo-bar');
  assert.equal(sanitizeSegment('--weird--'), 'weird');
  assert.equal(sanitizeSegment('a.b-c_d'), 'a.b-c_d');
  assert.equal(sanitizeSegment(''), '');
  assert.equal(sanitizeSegment(null), '');
  assert.equal(sanitizeSegment('///'), '');
  assert.equal(sanitizeSegment('x'.repeat(200)).length, 80);
});

test('isWithin matches exact paths and children on a separator boundary', () => {
  const base = path.join(path.sep, 'repo');
  assert.equal(isWithin(base, base), true);
  assert.equal(isWithin(base, path.join(base, 'sub', 'file')), true);
  // "/repo-evil" shares the prefix but is not inside "/repo"
  assert.equal(isWithin(base, `${base}-evil`), false);
  assert.equal(isWithin(base, path.join(path.sep, 'other')), false);
});

test('matchRemote prefers the longest configured remote name', () => {
  assert.equal(matchRemote('origin/main', ['origin']), 'origin');
  assert.equal(matchRemote('foo/bar/feature', ['foo', 'foo/bar']), 'foo/bar');
  assert.equal(matchRemote('origin', ['origin']), 'origin');
  assert.equal(matchRemote('originals/x', ['origin']), null);
  assert.equal(matchRemote('dev', ['origin']), null);
  assert.equal(matchRemote('origin/main', []), null);
  assert.equal(matchRemote(null, ['origin']), null);
  assert.equal(matchRemote('origin/main', null), null);
});

test('temporary removal rechecks safety and fences the actual Git spawn', async () => {
  const root = await fsp.realpath(await makeRepo());
  await git(root, ['commit', '--allow-empty', '-qm', 'init']);
  await git(root, ['branch', '-M', 'main']);
  await git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const created = await createWorktree(root, {
    detached: true,
    name: 'cleanup-fence',
    base: 'origin/main',
  });
  assert.equal(created.ok, true);
  const target = created.path;
  let fenced = false;
  const refused = await removeTemporaryWorktree(root, target, () => {
    fenced = true;
    throw new Error('Cleanup cancelled');
  });
  assert.equal(fenced, true);
  assert.equal(refused.ok, false);
  assert.equal((await fsp.stat(target)).isDirectory(), true);
  let finishCheck;
  let startedCheck;
  const checking = new Promise((resolve) => {
    startedCheck = resolve;
  });
  const processCheck = new Promise((resolve) => {
    finishCheck = resolve;
  });
  let committed = false;
  const processRefusal = removeTemporaryWorktree(
    root,
    target,
    () => {
      committed = true;
    },
    () => {
      startedCheck();
      return processCheck;
    },
  );
  await checking;
  assert.equal(committed, false);
  finishCheck(false);
  assert.equal((await processRefusal).reason, 'unsafe');
  assert.equal(committed, false, 'process discovery must finish before admission commits');
  assert.equal((await fsp.stat(target)).isDirectory(), true);
  const removed = await removeTemporaryWorktree(root, target, () => {});
  assert.equal(removed.ok, true);
  await assert.rejects(fsp.stat(target), { code: 'ENOENT' });
  const custom = await createWorktree(root, {
    detached: true,
    name: 'custom-temp',
    base: 'origin/main',
  });
  const moved = path.join(root, 'custom-temp-checkout');
  await git(root, ['worktree', 'move', custom.path, moved]);
  // A successful removal would prove the fence committed outside the shape.
  const customResult = await removeTemporaryWorktree(root, moved, () => {});
  assert.equal(customResult.ok, false);
  assert.equal(customResult.reason, 'unsafe');
});
