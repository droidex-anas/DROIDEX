import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, unlink, utimes, watch, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { applyProjectSnapshot } from './projectCopy.js';
import { runCommand } from './runWorker.js';
import { createBundle, createSnapshot } from './snapshot.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  return stdout;
}

const KEY_JSON = '{"private_key": "-----BEGIN PRIVATE KEY-----do-not-send"}\n';
const PRIVATE_FILES = [
  ...['.env.local', 'prod.env', '.envrc', 'server.PEM', 'a.key', 'a.p8', 'a.p12', 'a.pfx'],
  ...['a.ppk', 'a.jks', 'a.keystore', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519_work'],
  ...['.npmrc', '.yarnrc.yml', '.netrc', '_netrc', '.pypirc', '.pgpass', '.git-credentials'],
  ...['credentials', 'credentials.json', 'application_default_credentials.json', 'kubeconfig'],
  ...['.aws/config', '.azure/a', '.gcloud/a', '.kube/a/b', '.ssh/a', '.gnupg/a', 'account.json'],
  ...['.env~', '.env-production', '.env_backup', '.env copy', 'a.key.bak', 'b.PEM.old~'],
  'account.json.bak',
  'line\nbreak\t.pem',
];

async function repoState(repo: string) {
  const [branch, refs, status, cachedDiff, indexBytes] = await Promise.all([
    git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(repo, ['for-each-ref']),
    git(repo, ['--no-optional-locks', 'status', '--porcelain=v1', '-uall']),
    git(repo, ['diff', '--cached']),
    readFile(join(repo, '.git', 'index')),
  ]);
  return {
    branch: branch.trim(),
    refs,
    status,
    cachedDiff,
    indexHash: createHash('sha256').update(indexBytes).digest('hex'),
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('sidecar/src/runs critical invariants', () => {
  it('leaves the user index, branch, refs, and unsaved work untouched while private files stay at HEAD', async () => {
    const repo = await makeTempDir('droidex-runs-repo-');
    const copies = await makeTempDir('droidex-runs-copies-');

    await git(repo, ['init', '-q', '-b', 'feature/keep-me']);
    await writeFile(join(repo, '.gitignore'), 'ignored.txt\n');
    await writeFile(join(repo, '.env'), 'TEMPLATE=from-head\n');
    await writeFile(join(repo, 'tracked.json'), '"PRIVATE KEY-----"\n');
    await writeFile(join(repo, 'was-file.pem'), 'from head\n');
    await writeFile(join(repo, 'tracked.txt'), 'original\n');
    await writeFile(join(repo, 'to-delete.txt'), 'gone soon\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '-m', 'initial']);

    // Create staged, racy same-second same-size edit, force-staged ignored, deleted, literal pathspec, and private cases.
    await writeFile(join(repo, 'staged.txt'), 'staged content\n');
    await git(repo, ['add', 'staged.txt']);
    await writeFile(join(repo, 'ignored.txt'), 'force staged\n');
    await git(repo, ['add', '-f', 'ignored.txt']);
    await unlink(join(repo, 'to-delete.txt'));
    await writeFile(join(repo, 'unsaved.txt'), 'brand new\n');
    await writeFile(join(repo, '*'), 'literal star\n');
    await writeFile(join(repo, ':colon'), 'literal colon\n');
    await writeFile(join(repo, '.env'), 'SECRET=do-not-send\n');
    await writeFile(join(repo, 'tracked.json'), '"PRIVATE KEY-----"\n"do-not-send"\n');
    for (const file of PRIVATE_FILES) {
      for (const path of [`untracked/${file}`, `staged/${file}`, file]) {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(
          join(repo, path),
          file.startsWith('account.json') ? KEY_JSON : 'do-not-send\n',
        );
      }
    }
    await git(repo, ['add', 'staged']);
    await unlink(join(repo, 'was-file.pem'));
    await mkdir(join(repo, 'was-file.pem'));
    await writeFile(join(repo, 'was-file.pem', 'inside.txt'), 'now a folder\n');
    const racyTime = Math.floor(Date.now() / 1000) - 5;
    await writeFile(join(repo, 'tracked.txt'), 'staged-v1\n');
    await utimes(join(repo, 'tracked.txt'), racyTime, racyTime);
    await git(repo, ['add', 'tracked.txt']);
    await utimes(join(repo, '.git', 'index'), racyTime, racyTime);
    await writeFile(join(repo, 'tracked.txt'), 'edited-v2\n');
    await utimes(join(repo, 'tracked.txt'), racyTime, racyTime);

    const before = await repoState(repo);

    const snapshot = await createSnapshot(repo);
    assert.match(snapshot.notSent ?? '', /\.env \(committed version sent\).* and \d+ more$/);
    const bundle = await createBundle(snapshot);
    assert.equal(bundle.needed, true);

    try {
      const { copyDir } = await applyProjectSnapshot({
        copiesDir: copies,
        projectId: snapshot.projectId,
        commit: bundle.commit,
        bundlePath: bundle.filePath,
      });

      assert.equal(await readFile(join(copyDir, 'tracked.txt'), 'utf8'), 'edited-v2\n');
      assert.equal(await readFile(join(copyDir, 'staged.txt'), 'utf8'), 'staged content\n');
      assert.equal(await readFile(join(copyDir, 'ignored.txt'), 'utf8'), 'force staged\n');
      assert.equal(await readFile(join(copyDir, 'unsaved.txt'), 'utf8'), 'brand new\n');
      assert.equal(await readFile(join(copyDir, '*'), 'utf8'), 'literal star\n');
      assert.equal(await readFile(join(copyDir, ':colon'), 'utf8'), 'literal colon\n');
      assert.equal(existsSync(join(copyDir, 'to-delete.txt')), false);
      assert.equal(await readFile(join(copyDir, '.env'), 'utf8'), 'TEMPLATE=from-head\n');
      assert.equal(await readFile(join(copyDir, 'tracked.json'), 'utf8'), '"PRIVATE KEY-----"\n');
      assert.deepEqual((await git(copyDir, ['ls-files', '-z'])).split('\0').filter(Boolean), [
        ...['*', '.env', '.gitignore', ':colon', 'ignored.txt', 'staged.txt', 'tracked.json'],
        ...['tracked.txt', 'unsaved.txt', 'was-file.pem/inside.txt'],
      ]);
      // The copy's Git objects are all that the bundle brought.
      const sent = await git(copyDir, ['cat-file', '--batch-all-objects', '--batch']);
      assert.match(sent, /edited-v2/);
      assert.doesNotMatch(sent, /do-not-send/);
    } finally {
      await bundle.cleanup();
    }

    assert.deepEqual(await repoState(repo), before);

    // Also verify skip-worktree on a locally edited tracked .env still sends HEAD, in a later run.
    await writeFile(join(repo, 'unsaved.txt'), 'second run\n');
    await git(repo, ['update-index', '--skip-worktree', '.env']);
    const beforeSkip = await repoState(repo);
    const skipSnap = await createSnapshot(repo);
    const skipBundle = await createBundle({ ...skipSnap, lastRun: bundle.commit });
    try {
      const { copyDir } = await applyProjectSnapshot({
        copiesDir: copies,
        projectId: skipSnap.projectId,
        commit: skipBundle.commit,
        bundlePath: skipBundle.needed ? skipBundle.filePath : undefined,
      });
      assert.equal(await readFile(join(copyDir, '.env'), 'utf8'), 'TEMPLATE=from-head\n');
      assert.equal(await readFile(join(copyDir, 'unsaved.txt'), 'utf8'), 'second run\n');
    } finally {
      if (skipBundle.needed) await skipBundle.cleanup();
    }
    assert.deepEqual(await repoState(repo), beforeSkip);

    // Also verify a failed bundle call leaves refs and index untouched.
    await assert.rejects(createBundle({ repoRoot: snapshot.repoRoot, tree: '0'.repeat(40) }));
    assert.deepEqual(await repoState(repo), beforeSkip);
  });

  it('stopping or finishing a run terminates descendants across process groups and never hangs on open pipes', async () => {
    const work = await makeTempDir('droidex-runs-stop-');
    const controller = new AbortController();

    const abortCmd = `"${process.execPath}" -e "const {spawn}=require('child_process'); spawn(process.execPath,['-e','console.log(\\"READY:\\"+process.pid); require(\\"fs\\").writeFileSync(\\"ready\\",\\"\\"); setInterval(()=>{},60000)'],{detached:true,stdio:'inherit'}); setInterval(()=>{},60000);"`;

    const ready = (async () => {
      for await (const { filename } of watch(work)) if (filename === 'ready') return;
    })();
    void ready.then(() => {
      controller.abort();
    });
    const stoppedResult = await runCommand({
      cwd: work,
      command: abortCmd,
      outputFile: join(work, 'abort.log'),
      signal: controller.signal,
    });

    assert.equal(stoppedResult.stopped, true);
    const detachedPid = Number(/READY:(\d+)/.exec(stoppedResult.tail)?.[1]);
    assert.ok(detachedPid > 0);
    assert.throws(
      () => {
        process.kill(detachedPid, 0);
      },
      { code: 'ESRCH' },
    );

    // A command that exits while leaving a background child in its group ends it promptly.
    const bgResult = await runCommand({
      cwd: work,
      command: `"${process.execPath}" -e "setInterval(() => {}, 60000)" & echo BG=$!; echo done`,
      outputFile: join(work, 'bg.log'),
    });

    assert.equal(bgResult.exitCode, 0);
    assert.equal(bgResult.stopped, false);
    assert.match(bgResult.tail, /done/);
    const bgMatch = /BG=(\d+)/.exec(bgResult.tail);
    assert.ok(bgMatch);
    const bgPid = Number(bgMatch[1]);
    assert.throws(
      () => {
        process.kill(bgPid, 0);
      },
      { code: 'ESRCH' },
    );

    // A command that exits while a child in another process group holds stdout open must not hang.
    let holderPid: number | undefined;
    const holderCmd = `"${process.execPath}" -e "const {spawn}=require('child_process'); const c=spawn(process.execPath,['-e','console.log(\\"HOLDER:\\"+process.pid); setInterval(()=>{},60000)'],{detached:true,stdio:'inherit'}); c.unref();"`;
    try {
      const holderResult = await runCommand({
        cwd: work,
        command: holderCmd,
        outputFile: join(work, 'holder.log'),
      });
      holderPid = Number(/HOLDER:(\d+)/.exec(holderResult.tail)?.[1]);
      assert.equal(holderResult.exitCode, 0);
      assert.equal(holderResult.stopped, false);
    } finally {
      if (holderPid) {
        try {
          process.kill(holderPid, 'SIGKILL');
        } catch {
          // Holder already exited.
        }
      }
    }
  });
});
