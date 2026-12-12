import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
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
  'without node on PATH, an npm install runs its native binary',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'codex-npm-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const codexPackage = join(root, 'node_modules', '@openai', 'codex');
    const platformPackage = join(
      codexPackage,
      'node_modules',
      '@openai',
      `codex-${process.platform}-${process.arch}`,
    );
    const targets: Record<string, string | undefined> = {
      'darwin-arm64': 'aarch64-apple-darwin',
      'darwin-x64': 'x86_64-apple-darwin',
      'linux-arm64': 'aarch64-unknown-linux-musl',
      'linux-x64': 'x86_64-unknown-linux-musl',
    };
    const target = targets[`${process.platform}-${process.arch}`];
    if (!target) return t.skip('no Codex build for this platform');
    const binary = join(platformPackage, 'vendor', target, 'bin', 'codex');
    await mkdir(join(codexPackage, 'bin'), { recursive: true });
    await mkdir(dirname(binary), { recursive: true });
    await writeFile(join(codexPackage, 'bin', 'codex.js'), '#!/usr/bin/env node\n', {
      mode: 0o755,
    });
    await writeFile(join(platformPackage, 'package.json'), '{}');
    await writeFile(binary, '#!/bin/sh\nprintf native:%s "$*"\n', { mode: 0o755 });
    const shim = join(root, 'codex');
    await symlink(join(codexPackage, 'bin', 'codex.js'), shim);
    const emptyPath = join(root, 'empty-path');
    await mkdir(emptyPath);

    await withPath(emptyPath, async () => {
      const invocation = wrapCodexInvocation(shim, ['--version']);
      const { stdout } = await execFileAsync(invocation.execPath, invocation.execArgs, {
        env: invocation.env,
      });
      assert.equal(stdout, 'native:--version');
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
