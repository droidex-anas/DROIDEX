import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { planSecretRun, runSecretCommand } from './secretRunner.js';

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

function program(folder: string, name: string): string {
  const file = path.join(folder, name);
  writeFileSync(file, '#!/bin/sh\nexit 0\n');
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
