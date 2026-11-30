import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';

import { wrapCodexInvocation } from './codexExecutable.js';

const execFileAsync = promisify(execFile);

async function withPath<T>(path: string, body: () => Promise<T>): Promise<T> {
  const previous = process.env.PATH;
  process.env.PATH = path;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

async function writeLauncher(t: TestContext): Promise<{ directory: string; shim: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'codex-launcher-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, 'codex.js');
  await writeFile(
    script,
    `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
      args: process.argv.slice(2),
      electron: process.env.ELECTRON_RUN_AS_NODE ?? null,
      entrypoint: process.argv[1],
      runtimeMarker: process.env.RUNTIME_MARKER ?? null,
    }));`,
    { mode: 0o755 },
  );
  const shim = join(directory, 'codex');
  await symlink(script, shim);
  return { directory, shim };
}

test(
  'the embedded runtime fallback works without node on PATH and does not leak its switch',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { directory, shim } = await writeLauncher(t);
    const emptyPath = join(directory, 'empty-path');
    await mkdir(emptyPath);

    await withPath(emptyPath, async () => {
      const invocation = wrapCodexInvocation(shim, ['--version']);
      const { stdout } = await execFileAsync(invocation.execPath, invocation.execArgs, {
        env: invocation.env,
      });

      assert.deepEqual(JSON.parse(stdout), {
        args: ['--version'],
        electron: null,
        entrypoint: shim,
        runtimeMarker: null,
      });
    });
  },
);

test(
  'a JavaScript launcher prefers the Node runtime on PATH',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { directory, shim } = await writeLauncher(t);
    const nodeBin = join(directory, 'node-bin');
    await mkdir(nodeBin);
    await writeFile(
      join(nodeBin, 'node'),
      '#!/bin/sh\nexport RUNTIME_MARKER=path-node\nexec "$REAL_NODE" "$@"\n',
      { mode: 0o755 },
    );

    await withPath(relative(process.cwd(), nodeBin), async () => {
      const invocation = wrapCodexInvocation(shim, ['--version']);
      assert.ok(isAbsolute(invocation.execPath));
      const { stdout } = await execFileAsync(invocation.execPath, invocation.execArgs, {
        env: { ...invocation.env, REAL_NODE: process.execPath },
      });

      assert.deepEqual(JSON.parse(stdout), {
        args: ['--version'],
        electron: null,
        entrypoint: shim,
        runtimeMarker: 'path-node',
      });
    });
  },
);
