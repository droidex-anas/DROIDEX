import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants as osConstants, getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { tolerantCommandRunner } from './processTree.js';
import { applyBackgroundPriority, backgroundInvocation } from './subprocessPriority.js';

const BELOW_NORMAL = osConstants.priority.PRIORITY_BELOW_NORMAL;

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeExecutable(
  dir: string,
  name: string,
  body: string | Uint8Array = '#!/bin/sh\nexit 0\n',
  mode = 0o755,
): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, body);
  chmodSync(filePath, mode);
  return filePath;
}

async function readMachPriority(pid: number): Promise<number> {
  const out = await tolerantCommandRunner('ps', ['-o', 'pri=', '-p', String(pid)]);
  return Number(out.trim());
}

test('backgroundInvocation wraps runnable targets with macOS taskpolicy utility QoS', (t) => {
  const dir = makeTempDir(t, 'subprocess-prio-');
  const fakeTaskpolicy = makeExecutable(dir, 'taskpolicy');
  const target = makeExecutable(dir, 'agent-cli');
  // Little-endian 64-bit Mach-O magic header (MH_MAGIC_64).
  const machoBinary = makeExecutable(dir, 'macho-cli', Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
  const relBin = join(dir, 'relbin');
  mkdirSync(relBin);
  makeExecutable(relBin, 'rel-cli');

  assert.deepEqual(
    backgroundInvocation(target, ['--flag', 'value'], {
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', target, '--flag', 'value'],
    },
  );

  assert.deepEqual(
    backgroundInvocation(machoBinary, ['run'], {
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', machoBinary, 'run'],
    },
  );

  assert.deepEqual(
    backgroundInvocation('./agent-cli', ['acp'], {
      cwd: dir,
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', './agent-cli', 'acp'],
    },
  );

  assert.deepEqual(
    backgroundInvocation('agent-cli', ['app-server'], {
      env: { PATH: dir },
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', 'agent-cli', 'app-server'],
    },
  );

  // Relative and empty PATH entries resolve against cwd, matching POSIX execvp.
  assert.deepEqual(
    backgroundInvocation('rel-cli', ['run'], {
      cwd: dir,
      env: { PATH: 'relbin' },
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', 'rel-cli', 'run'],
    },
  );

  assert.deepEqual(
    backgroundInvocation('agent-cli', ['run'], {
      cwd: dir,
      env: { PATH: ':/usr/bin' },
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', 'agent-cli', 'run'],
    },
  );

  // Explicit env without PATH falls back to macOS default search path (/usr/bin:/bin).
  if (process.platform === 'darwin') {
    assert.deepEqual(
      backgroundInvocation('sh', ['-c', 'exit 0'], {
        env: {},
        platform: 'darwin',
        taskpolicyPath: fakeTaskpolicy,
      }),
      {
        command: fakeTaskpolicy,
        args: ['-c', 'utility', '--', 'sh', '-c', 'exit 0'],
      },
    );
  }

  // Execute-only native binaries (mode 0111) still wrap even without read access.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const execOnly = makeExecutable(
      dir,
      'exec-only-cli',
      Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
      0o111,
    );
    t.after(() => {
      try {
        chmodSync(execOnly, 0o755);
      } catch {
        // Best-effort cleanup before temp dir removal.
      }
    });
    assert.deepEqual(
      backgroundInvocation(execOnly, ['run'], {
        platform: 'darwin',
        taskpolicyPath: fakeTaskpolicy,
      }),
      {
        command: fakeTaskpolicy,
        args: ['-c', 'utility', '--', execOnly, 'run'],
      },
    );
  }

  // Never double-wrap taskpolicy itself.
  assert.deepEqual(
    backgroundInvocation(fakeTaskpolicy, ['-c', 'utility', '--', target], {
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', target],
    },
  );
});

test('backgroundInvocation leaves non-macOS, missing, or unexecutable targets unwrapped', (t) => {
  const dir = makeTempDir(t, 'subprocess-prio-unwrapped-');
  const fakeTaskpolicy = makeExecutable(dir, 'taskpolicy');
  const target = makeExecutable(dir, 'agent-cli');
  const noShebang = makeExecutable(dir, 'no-shebang', 'exit 0\n');
  const badShebang = makeExecutable(dir, 'bad-shebang', '#!/nonexistent/interp/xyz\nexit 0\n');
  const relativeShebang = makeExecutable(dir, 'rel-shebang', '#!./agent-cli\nexit 0\n');
  const nonExecutable = join(dir, 'not-runnable');
  writeFileSync(nonExecutable, 'plain text');
  chmodSync(nonExecutable, 0o644);
  const subDir = join(dir, 'subdir');
  mkdirSync(subDir);

  const cases: {
    label: string;
    command: string;
    args: string[];
    options: Parameters<typeof backgroundInvocation>[2];
  }[] = [
    {
      label: 'linux',
      command: target,
      args: ['run'],
      options: { platform: 'linux', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'win32',
      command: target,
      args: ['run'],
      options: { platform: 'win32', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'missing taskpolicy binary',
      command: target,
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: join(dir, 'missing-taskpolicy') },
    },
    {
      label: 'missing absolute target',
      command: join(dir, 'does-not-exist'),
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'missing bare target on PATH',
      command: 'agent-cli',
      args: ['run'],
      options: { platform: 'darwin', env: { PATH: subDir }, taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'explicitly empty PATH disables search',
      command: 'sh',
      args: ['run'],
      options: { platform: 'darwin', env: { PATH: '' }, taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'non-executable file',
      command: nonExecutable,
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'executable text file without shebang',
      command: noShebang,
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'script with missing shebang interpreter',
      command: badShebang,
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'script with relative shebang interpreter',
      command: relativeShebang,
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'directory path',
      command: subDir,
      args: ['run'],
      options: { platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
  ];

  for (const entry of cases) {
    assert.deepEqual(
      backgroundInvocation(entry.command, entry.args, entry.options),
      { command: entry.command, args: entry.args },
      entry.label,
    );
  }
});

test('applyBackgroundPriority sets below-normal priority and ignores invalid PIDs or OS errors', () => {
  const calls: { pid: number; priority: number }[] = [];
  const record = (pid: number, priority: number): void => {
    calls.push({ pid, priority });
  };

  assert.equal(applyBackgroundPriority(4242, record), true);
  assert.equal(applyBackgroundPriority({ pid: 9001 }, record), true);
  assert.deepEqual(calls, [
    { pid: 4242, priority: BELOW_NORMAL },
    { pid: 9001, priority: BELOW_NORMAL },
  ]);

  assert.equal(applyBackgroundPriority(undefined, record), false);
  assert.equal(applyBackgroundPriority({ pid: undefined }, record), false);
  assert.equal(applyBackgroundPriority(0, record), false);
  assert.equal(applyBackgroundPriority(-5, record), false);
  assert.equal(applyBackgroundPriority(1.5, record), false);
  assert.equal(calls.length, 2);

  for (const code of ['ESRCH', 'EACCES', 'ENOSYS']) {
    const failing = (): void => {
      throw Object.assign(new Error(code), { code });
    };
    assert.equal(applyBackgroundPriority(4242, failing), false, code);
  }
});

test('spawned child and grandchild inherit lowered OS priority and preserve exit codes and signals', async () => {
  const probeScript = `
    const { execFileSync } = require('node:child_process');
    const { getPriority } = require('node:os');
    const readPri = () => process.platform === 'darwin'
      ? Number(execFileSync('ps', ['-o', 'pri=', '-p', String(process.pid)], { encoding: 'utf8' }).trim())
      : null;
    const grandchildScript = 'const {execFileSync}=require("node:child_process");const {getPriority}=require("node:os");const pri=process.platform==="darwin"?Number(execFileSync("ps",["-o","pri=","-p",String(process.pid)],{encoding:"utf8"}).trim()):null;console.log(JSON.stringify({nice:getPriority(0),pri}));';
    const grandchild = JSON.parse(execFileSync(process.execPath, ['-e', grandchildScript], { encoding: 'utf8' }).trim());
    console.log(JSON.stringify({ pid: process.pid, nice: getPriority(0), pri: readPri(), grandchild }));
    process.exit(42);
  `;

  const parentNice = getPriority(0);
  const launch = backgroundInvocation(process.execPath, ['-e', probeScript]);
  const child = spawn(launch.command, launch.args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const applied = applyBackgroundPriority(child);
  if (parentNice <= BELOW_NORMAL) assert.equal(applied, true);

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const [exitCode, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
    (resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, sig) => {
        resolve([code, sig]);
      });
    },
  );

  assert.equal(stderr, '');
  assert.equal(exitCode, 42);
  assert.equal(signal, null);

  const report = JSON.parse(stdout.trim()) as {
    pid: number;
    nice: number;
    pri: number | null;
    grandchild: { nice: number; pri: number | null };
  };
  assert.equal(report.pid, child.pid);

  const expectedNice = Math.max(parentNice, BELOW_NORMAL);
  assert.equal(report.nice, expectedNice);
  assert.equal(report.grandchild.nice, expectedNice);

  if (process.platform === 'darwin') {
    const parentPri = await readMachPriority(process.pid);
    const expectedMaxPri = Math.min(parentPri, 20);
    assert.ok(
      report.pri !== null && report.pri <= expectedMaxPri,
      `child pri=${String(report.pri)}`,
    );
    assert.ok(
      report.grandchild.pri !== null && report.grandchild.pri <= expectedMaxPri,
      `grandchild pri=${String(report.grandchild.pri)}`,
    );
  }

  // Verify SIGTERM reaches the child directly with no lingering wrapper.
  const termLaunch = backgroundInvocation(process.execPath, [
    '-e',
    'process.on("SIGTERM", () => { process.stdout.write("terminated"); process.exit(0); }); process.stdout.write("ready\\n"); setInterval(() => {}, 1000);',
  ]);
  const termChild = spawn(termLaunch.command, termLaunch.args, {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  applyBackgroundPriority(termChild);
  let termOut = '';
  const termClosed = new Promise<number | null>((resolve, reject) => {
    termChild.once('error', reject);
    termChild.once('close', (code) => {
      resolve(code);
    });
  });
  termChild.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    termOut += chunk;
    if (termOut.includes('ready')) termChild.kill('SIGTERM');
  });
  assert.equal(await termClosed, 0);
  assert.ok(termOut.includes('terminated'));
});
