import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

async function repoState(repo: string) {
  const [branch, refs, status, cachedDiff, indexBytes] = await Promise.all([
    git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(repo, ['for-each-ref']),
    git(repo, ['status', '--porcelain=v1', '-uall']),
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
  it('leaves the user index, branch, refs, and unsaved work untouched while excluding untracked .env files', async () => {
    const repo = await makeTempDir('droidex-runs-repo-');
    const copies = await makeTempDir('droidex-runs-copies-');

    await git(repo, ['init', '-q', '-b', 'feature/keep-me']);
    await writeFile(join(repo, 'tracked.txt'), 'original\n');
    await writeFile(join(repo, 'to-delete.txt'), 'gone soon\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '-m', 'initial']);

    // Create staged, unstaged, deleted, untracked, and untracked .env files.
    await writeFile(join(repo, 'staged.txt'), 'staged content\n');
    await git(repo, ['add', 'staged.txt']);
    await writeFile(join(repo, 'tracked.txt'), 'edited locally\n');
    await unlink(join(repo, 'to-delete.txt'));
    await writeFile(join(repo, 'unsaved.txt'), 'brand new\n');
    await writeFile(join(repo, '.env'), 'SECRET=do-not-send\n');
    await writeFile(join(repo, '.env.local'), 'TOKEN=also-do-not-send\n');

    const before = await repoState(repo);

    const snapshot = await createSnapshot(repo);
    assert.equal(snapshot.skippedEnv, true);
    const bundle = await createBundle({
      repoRoot: snapshot.repoRoot,
      commit: snapshot.commit,
      have: [],
    });
    assert.equal(bundle.needed, true);

    try {
      const { copyDir } = await applyProjectSnapshot({
        copiesDir: copies,
        projectId: snapshot.projectId,
        commit: bundle.commit,
        bundlePath: bundle.filePath,
      });

      assert.equal(await readFile(join(copyDir, 'tracked.txt'), 'utf8'), 'edited locally\n');
      assert.equal(await readFile(join(copyDir, 'staged.txt'), 'utf8'), 'staged content\n');
      assert.equal(await readFile(join(copyDir, 'unsaved.txt'), 'utf8'), 'brand new\n');
      assert.equal(existsSync(join(copyDir, 'to-delete.txt')), false);
      assert.equal(existsSync(join(copyDir, '.env')), false);
      assert.equal(existsSync(join(copyDir, '.env.local')), false);
    } finally {
      await bundle.cleanup();
    }

    assert.deepEqual(await repoState(repo), before);

    // Also verify a failed bundle call leaves refs and index untouched.
    await assert.rejects(
      createBundle({
        repoRoot: snapshot.repoRoot,
        commit: '0'.repeat(40),
        have: [],
      }),
    );
    assert.deepEqual(await repoState(repo), before);
  });

  it('stopping or finishing a run terminates the command and every child process it started', async () => {
    const work = await makeTempDir('droidex-runs-stop-');
    const controller = new AbortController();

    let grandchildPid: number | undefined;
    let seen = '';
    const abortCmd = `"${process.execPath}" -e "console.log('READY:' + process.pid); setInterval(() => {}, 60000)" & wait`;

    const stoppedResult = await runCommand({
      cwd: work,
      command: abortCmd,
      outputFile: join(work, 'abort.log'),
      signal: controller.signal,
      onOutput: (chunk) => {
        seen += chunk;
        const match = /READY:(\d+)/.exec(seen);
        if (match && grandchildPid === undefined) {
          grandchildPid = Number(match[1]);
          controller.abort();
        }
      },
    });

    assert.equal(stoppedResult.stopped, true);
    assert.notEqual(grandchildPid, undefined);
    assert.throws(
      () => {
        if (grandchildPid !== undefined) process.kill(grandchildPid, 0);
      },
      { code: 'ESRCH' },
    );

    // A command that exits while leaving a background child behind must return
    // promptly and leave no background process running.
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
  });
});
