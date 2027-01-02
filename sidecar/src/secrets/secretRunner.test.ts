import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { mainCheckout, planSecretRun, runSecretCommand } from './secretRunner.js';

const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'secret-run-project-')));
// The runner refuses programs in /tmp, which is tmpdir() on Linux, so the
// allowed program lives in the package's ignored cache instead.
const cache = path.join(import.meta.dirname, '../../node_modules/.cache');
mkdirSync(cache, { recursive: true });
const bin = realpathSync(mkdtempSync(path.join(cache, 'secret-run-bin-')));
test.after(() => {
  rmSync(bin, { recursive: true, force: true });
});
const PATH = `${bin}:/bin:/usr/bin`;
// The runner refuses programs in the temporary folder, where these fixtures
// live, so the folder it treats as temporary is a separate one.
const temporary = realpathSync(mkdtempSync(path.join(tmpdir(), 'secret-run-tmp-')));
process.env.TMPDIR = temporary;

function program(folder: string, name: string, script = 'exit 0'): string {
  const file = path.join(folder, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}

const never = new AbortController().signal;

test('arguments reach the program as literal text, with no shell between', async () => {
  const plan = await planSecretRun(
    { argv: ['echo', '$(whoami)', 'a;b', '`id`'], secrets: ['GH_TOKEN'] },
    project,
    { PATH },
  );
  const result = await runSecretCommand(plan, { GH_TOKEN: 'ghp_canary_value' }, never, { PATH });
  assert.equal(result.stdout, '$(whoami) a;b `id`\n');
  assert.equal(result.exitCode, 0);
});

test('the secret is in the child environment and the bridge token is not', async () => {
  const previous = process.env.BRIDGE_TOKEN;
  process.env.BRIDGE_TOKEN = 'bridge-canary';
  try {
    const plan = await planSecretRun({ argv: ['env'], secrets: ['GH_TOKEN'] }, project, { PATH });
    const result = await runSecretCommand(plan, { GH_TOKEN: 'ghp_canary_value' }, never);
    assert.match(result.stdout, /^GH_TOKEN=\[secret GH_TOKEN\]$/m);
    assert.match(result.stdout, /^GIT_CONFIG_KEY_0=core\.hooksPath$/m);
    assert.doesNotMatch(result.stdout, /BRIDGE_TOKEN|bridge-canary|ghp_canary_value/);
  } finally {
    if (previous === undefined) delete process.env.BRIDGE_TOKEN;
    else process.env.BRIDGE_TOKEN = previous;
  }
});

test('a program the agent could have written is refused', async () => {
  const planted = program(project, 'gh');
  await assert.rejects(
    planSecretRun({ argv: ['./gh'], secrets: ['GH_TOKEN'] }, project, { PATH }),
    /not a relative path/,
  );
  await assert.rejects(
    planSecretRun({ argv: [planted], secrets: ['GH_TOKEN'] }, project, { PATH }),
    /where agents can write/,
  );
  await assert.rejects(
    planSecretRun({ argv: ['gh'], secrets: ['GH_TOKEN'] }, project, { PATH: `${project}:${PATH}` }),
    /where agents can write/,
  );
  await assert.rejects(
    planSecretRun({ argv: [program(temporary, 'gh')], secrets: ['GH_TOKEN'] }, project, { PATH }),
    /where agents can write/,
  );
});

test('a login that would store the token is refused', async () => {
  program(bin, 'gh');
  await assert.rejects(
    planSecretRun(
      { argv: ['gh', 'auth', 'login', '--with-token'], stdin: 'GH_TOKEN', secrets: [] },
      project,
      {
        PATH,
      },
    ),
    /GH_TOKEN for gh/,
  );
  const plan = await planSecretRun(
    { argv: ['gh', 'pr', 'create'], secrets: ['GH_TOKEN'] },
    project,
    { PATH },
  );
  assert.equal(plan.resolvedPath, path.join(bin, 'gh'));
  for (const argv of [
    ['gh', 'extension', 'exec', 'x'],
    ['gh', 'copilot', 'suggest'],
  ]) {
    await assert.rejects(
      planSecretRun({ argv, secrets: ['GH_TOKEN'] }, project, { PATH }),
      /own commands/,
    );
  }
});

function onWindows(t: TestContext) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  const { PATH: searchPath, PATHEXT } = process.env;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  process.env.PATH = PATH;
  process.env.PATHEXT = '.exe;.cmd';
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    process.env.PATH = searchPath;
    if (PATHEXT === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = PATHEXT;
  });
}

test('a Windows login is refused whatever extension its program has', async (t) => {
  onWindows(t);
  for (const file of [program(bin, 'gh.exe'), program(bin, 'vercel.cmd')]) {
    const { name } = path.parse(file);
    for (const argv0 of [name, file])
      await assert.rejects(
        planSecretRun({ argv: [argv0, 'auth', 'login'], secrets: ['GH_TOKEN'] }, project),
        /does not run logins/,
      );
  }
});

test('a cancelled run on Windows stops the whole process tree', async (t) => {
  onWindows(t);
  const killed = path.join(bin, 'killed');
  program(bin, 'taskkill', `echo "$@" > '${killed}'; kill -9 "$4"`);
  program(bin, 'slow.exe', 'echo $$; exec sleep 30');
  const plan = await planSecretRun({ argv: ['slow'], secrets: ['GH_TOKEN'] }, project);
  const abort = new AbortController();
  const run = runSecretCommand(plan, { GH_TOKEN: 'ghp_canary_value' }, abort.signal);
  setTimeout(() => {
    abort.abort(new Error('cancelled'));
  }, 300);
  await assert.rejects(run, /cancelled/);
  assert.match(readFileSync(killed, 'utf8'), /^\/T \/F \/PID \d+\n$/);
});

test('a worktree names its main checkout with either path separator', () => {
  assert.equal(mainCheckout('/repo/.git/worktrees/one'), '/repo');
  assert.equal(mainCheckout('C:\\repo\\.git\\worktrees\\one'), 'C:\\repo');
  assert.equal(mainCheckout('C:/repo/.git/modules/one'), undefined);
});
