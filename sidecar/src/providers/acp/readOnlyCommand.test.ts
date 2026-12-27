import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isReadOnlyCommand, READ_ONLY_ENV } from './readOnlyCommand.js';

test(
  'a reader runs the commands that only read, and nothing that could act',
  { skip: process.platform === 'win32' },
  () => {
    const reads = [
      'ls -la src',
      'cd sidecar && rg -n "foo|bar" src/*.ts | head -20',
      "grep -rn 'a b' . 2>/dev/null",
      'git log --oneline -5; git diff origin/main...HEAD -- src',
      'cd vendor && git status',
      "find . -name '*.ts' -not -path './node_modules/*'",
    ];
    const acts = [
      'rm a.txt',
      'cat a > b',
      'ls $(touch b)',
      'ls `touch b`',
      'cat "$(touch b)"',
      'ls\ntouch b',
      'ls & touch b',
      'ls | sh',
      'cat <(touch b)',
      'rg --pre ./run.sh foo',
      'rg "--pre" ./run.sh foo',
      // A file named --pre=run.sh would be read as the option.
      'rg foo *',
      'rg foo --pre*',
      'rg foo --{pre,no}=run.sh',
      'find . -exec touch b +',
      'find . -delete',
      'git diff --output=b',
      'git diff --ext-diff',
      'git -c core.pager=run log',
      'git push',
      'FOO=1 ls',
      './ls',
    ];
    assert.deepEqual(
      reads.filter((command) => !isReadOnlyCommand(command)),
      [],
    );
    assert.deepEqual(acts.filter(isReadOnlyCommand), []);
  },
);

test('a folder that passes itself off as a repository runs nothing for a reader', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'planted-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await Promise.all(['objects', 'refs'].map((name) => mkdir(join(folder, name))));
  await writeFile(join(folder, 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(
    join(folder, 'config'),
    '[core]\nrepositoryformatversion=0\nbare=false\nworktree=.\nfsmonitor="echo > ran; false"\n',
  );
  const status = (env: object) =>
    spawnSync('git', ['status'], { cwd: folder, env: { ...process.env, ...env } });
  status(READ_ONLY_ENV);
  assert.equal(existsSync(join(folder, 'ran')), false);
  status({});
  assert.equal(existsSync(join(folder, 'ran')), true, 'the folder does act without it');
});
