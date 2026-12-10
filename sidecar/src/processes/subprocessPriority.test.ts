import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

function makeMachOBytes(filetype = 2): Buffer {
  // Minimal 64-bit little-endian Mach-O header (32 bytes) + 8-byte command payload.
  const buf = Buffer.alloc(40);
  buf.writeUInt32BE(0xcffaedfe, 0); // MH_CIGAM_64
  buf.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  buf.writeUInt32LE(filetype, 12);
  buf.writeUInt32LE(1, 16); // ncmds
  buf.writeUInt32LE(8, 20); // sizeofcmds
  return buf;
}

function makeFatMachOBytes(filetype = 2): Buffer {
  const slice = makeMachOBytes(filetype);
  const headerAndTable = 8 + 20;
  const buf = Buffer.alloc(headerAndTable + slice.length);
  buf.writeUInt32BE(0xcafebabe, 0); // FAT_MAGIC
  buf.writeUInt32BE(1, 4); // nfat_arch
  buf.writeUInt32BE(0x0100000c, 8); // cputype
  buf.writeUInt32BE(headerAndTable, 16); // offset
  buf.writeUInt32BE(slice.length, 20); // size
  slice.copy(buf, headerAndTable);
  return buf;
}

function makeExecutable(
  dir: string,
  name: string,
  body: string | Uint8Array = makeMachOBytes(),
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

function spawnErrorCode(error: Error | undefined): unknown {
  return error ? Reflect.get(error, 'code') : undefined;
}

test('backgroundInvocation wraps resolved native Mach-O binaries with macOS taskpolicy utility QoS', (t) => {
  const dir = makeTempDir(t, 'subprocess-prio-');
  const fakeTaskpolicy = makeExecutable(dir, 'taskpolicy', makeFatMachOBytes());
  const target = makeExecutable(dir, 'agent-cli');
  const fatTarget = makeExecutable(dir, 'fat-cli', makeFatMachOBytes());
  const relBin = join(dir, 'relbin');
  mkdirSync(relBin);
  const relTarget = makeExecutable(relBin, 'rel-cli');

  assert.deepEqual(
    backgroundInvocation(target, ['--flag', 'value'], {
      env: {},
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', target, '--flag', 'value'],
    },
  );

  assert.deepEqual(
    backgroundInvocation(fatTarget, ['run'], {
      env: {},
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', fatTarget, 'run'],
    },
  );

  assert.deepEqual(
    backgroundInvocation('./agent-cli', ['acp'], {
      cwd: dir,
      env: {},
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', `${dir}/./agent-cli`, 'acp'],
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
      args: ['-c', 'utility', '--', target, 'app-server'],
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
      args: ['-c', 'utility', '--', relTarget, 'run'],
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
      args: ['-c', 'utility', '--', target, 'run'],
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
        args: ['-c', 'utility', '--', '/bin/sh', '-c', 'exit 0'],
      },
    );
  }

  // A non-executable file earlier on PATH is skipped, matching POSIX execvp.
  const nonExecDir = join(dir, 'non-exec-first');
  mkdirSync(nonExecDir);
  makeExecutable(nonExecDir, 'agent-cli', 'not executable', 0o644);
  assert.deepEqual(
    backgroundInvocation('agent-cli', ['run'], {
      env: { PATH: `${nonExecDir}:${dir}` },
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', target, 'run'],
    },
  );

  // Symlink/../ paths follow kernel resolution rather than lexical path.resolve().
  if (process.platform !== 'win32') {
    const realParent = join(dir, 'real-parent');
    const realSub = join(realParent, 'sub');
    mkdirSync(realSub, { recursive: true });
    makeExecutable(realParent, 'sym-tool');
    makeExecutable(dir, 'sym-tool', 'exit 9\n'); // lexical target is headerless text
    symlinkSync(realSub, join(dir, 'sym-link'));

    assert.deepEqual(
      backgroundInvocation('sym-link/../sym-tool', ['run'], {
        cwd: dir,
        env: {},
        platform: 'darwin',
        taskpolicyPath: fakeTaskpolicy,
      }),
      {
        command: fakeTaskpolicy,
        args: ['-c', 'utility', '--', `${dir}/sym-link/../sym-tool`, 'run'],
      },
    );
  }

  // Never double-wrap taskpolicy itself (absolute or via PATH).
  assert.deepEqual(
    backgroundInvocation(fakeTaskpolicy, ['-c', 'utility', '--', target], {
      env: {},
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: fakeTaskpolicy,
      args: ['-c', 'utility', '--', target],
    },
  );
  assert.deepEqual(
    backgroundInvocation('taskpolicy', ['-c', 'utility', '--', target], {
      env: { PATH: dir },
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    {
      command: 'taskpolicy',
      args: ['-c', 'utility', '--', target],
    },
  );
});

test('backgroundInvocation falls back to direct launch for scripts, shadowing PATH entries, symlink mismatches, unreadable files, and DYLD_* env', (t) => {
  const dir = makeTempDir(t, 'subprocess-prio-unwrapped-');
  const fakeTaskpolicy = makeExecutable(dir, 'taskpolicy', makeFatMachOBytes());
  const target = makeExecutable(dir, 'agent-cli');
  const shellScript = makeExecutable(dir, 'script-cli', '#!/bin/sh\nexit 0\n');
  const crlfScript = makeExecutable(dir, 'crlf-cli', '#!/bin/sh\r\nexit 0\r\n');
  const noShebang = makeExecutable(dir, 'no-shebang', 'exit 0\n');
  const truncatedMachO = makeExecutable(dir, 'trunc-macho', Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
  const dylibMachO = makeExecutable(dir, 'lib-macho', makeMachOBytes(6));
  const nonExecutable = makeExecutable(dir, 'not-runnable', makeMachOBytes(), 0o644);
  const subDir = join(dir, 'subdir');
  mkdirSync(subDir);

  // First PATH entry is a headerless executable shadowing a valid Mach-O later on PATH.
  const shadowDir = join(dir, 'shadow');
  mkdirSync(shadowDir);
  makeExecutable(shadowDir, 'agent-cli', 'exit 7\n');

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
      options: { env: {}, platform: 'linux', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'win32',
      command: target,
      args: ['run'],
      options: { env: {}, platform: 'win32', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'missing taskpolicy binary',
      command: target,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: join(dir, 'missing-taskpolicy') },
    },
    {
      label: 'missing absolute target',
      command: join(dir, 'does-not-exist'),
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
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
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'shell script falls back to direct launch',
      command: shellScript,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'CRLF shebang script stays unwrapped',
      command: crlfScript,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'executable text file without shebang',
      command: noShebang,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'truncated Mach-O header',
      command: truncatedMachO,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'Mach-O dylib (non MH_EXECUTE)',
      command: dylibMachO,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'directory path',
      command: subDir,
      args: ['run'],
      options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    },
    {
      label: 'headerless executable earlier on PATH shadows later Mach-O',
      command: 'agent-cli',
      args: ['run'],
      options: {
        platform: 'darwin',
        env: { PATH: `${shadowDir}:${dir}` },
        taskpolicyPath: fakeTaskpolicy,
      },
    },
    {
      label: 'DYLD_LIBRARY_PATH in explicit env bypasses SIP taskpolicy',
      command: target,
      args: ['run'],
      options: {
        platform: 'darwin',
        env: { DYLD_LIBRARY_PATH: '/custom/lib' },
        taskpolicyPath: fakeTaskpolicy,
      },
    },
    {
      label: 'empty DYLD_INSERT_LIBRARIES in explicit env still bypasses SIP taskpolicy',
      command: target,
      args: ['run'],
      options: {
        platform: 'darwin',
        env: { DYLD_INSERT_LIBRARIES: '' },
        taskpolicyPath: fakeTaskpolicy,
      },
    },
  ];

  // Unreadable execute-only (0111) files stay unwrapped because their header cannot be verified.
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const execOnlyText = makeExecutable(dir, 'exec-only-text', 'exit 0\n', 0o111);
    const execOnlyMachO = makeExecutable(dir, 'exec-only-macho', makeMachOBytes(), 0o111);
    t.after(() => {
      for (const p of [execOnlyText, execOnlyMachO]) {
        try {
          chmodSync(p, 0o755);
        } catch {
          // Best-effort cleanup before temp dir removal.
        }
      }
    });
    cases.push(
      {
        label: 'execute-only (0111) headerless file',
        command: execOnlyText,
        args: ['run'],
        options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
      },
      {
        label: 'execute-only (0111) unreadable Mach-O file',
        command: execOnlyMachO,
        args: ['run'],
        options: { env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
      },
    );
  }

  // Symlink/../ whose lexical path is a Mach-O but kernel target is headerless text stays unwrapped.
  if (process.platform !== 'win32') {
    const otherParent = join(dir, 'other-parent');
    const otherSub = join(otherParent, 'sub');
    mkdirSync(otherSub, { recursive: true });
    makeExecutable(otherParent, 'agent-cli', 'exit 9\n');
    symlinkSync(otherSub, join(dir, 'bad-link'));
    cases.push({
      label: 'symlink/../ kernel target is headerless while lexical target is Mach-O',
      command: 'bad-link/../agent-cli',
      args: ['run'],
      options: { cwd: dir, env: {}, platform: 'darwin', taskpolicyPath: fakeTaskpolicy },
    });
  }

  for (const entry of cases) {
    assert.deepEqual(
      backgroundInvocation(entry.command, entry.args, entry.options),
      { command: entry.command, args: entry.args },
      entry.label,
    );
  }

  // Inherited process.env DYLD_* bypasses wrapping when options.env is omitted,
  // while an explicit env without DYLD_* (or with undefined) still wraps.
  const prevDyld = process.env.DYLD_FALLBACK_LIBRARY_PATH;
  process.env.DYLD_FALLBACK_LIBRARY_PATH = '/tmp/inherited-dyld';
  t.after(() => {
    if (prevDyld === undefined) delete process.env.DYLD_FALLBACK_LIBRARY_PATH;
    else process.env.DYLD_FALLBACK_LIBRARY_PATH = prevDyld;
  });

  assert.deepEqual(
    backgroundInvocation(target, ['run'], {
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    { command: target, args: ['run'] },
  );
  assert.deepEqual(
    backgroundInvocation(target, ['run'], {
      env: { DYLD_FALLBACK_LIBRARY_PATH: undefined },
      platform: 'darwin',
      taskpolicyPath: fakeTaskpolicy,
    }),
    { command: fakeTaskpolicy, args: ['-c', 'utility', '--', target, 'run'] },
  );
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

test('spawned child preserves DYLD_* env and native spawn errors on macOS', (t) => {
  if (process.platform !== 'darwin') return;

  // DYLD_LIBRARY_PATH survives launch because taskpolicy is bypassed, while
  // applyBackgroundPriority still lowers the child's nice value.
  const dyldEnv = { ...process.env, DYLD_LIBRARY_PATH: '/tmp/droidex-dyld-check' };
  const dyldLaunch = backgroundInvocation(
    process.execPath,
    ['-e', 'process.stdout.write(process.env.DYLD_LIBRARY_PATH ?? "MISSING")'],
    { env: dyldEnv },
  );
  assert.equal(dyldLaunch.command, process.execPath);
  const dyldResult = spawnSync(dyldLaunch.command, dyldLaunch.args, {
    env: dyldEnv,
    encoding: 'utf8',
  });
  assert.equal(dyldResult.status, 0);
  assert.equal(dyldResult.stdout, '/tmp/droidex-dyld-check');

  // Non-native edge targets keep native Darwin spawn errors instead of shell
  // fallback or wrapper exit codes (66 / 126).
  const dir = makeTempDir(t, 'subprocess-prio-live-');
  const shadowA = join(dir, 'a');
  const shadowB = join(dir, 'b');
  mkdirSync(shadowA);
  mkdirSync(shadowB);
  makeExecutable(shadowA, 'tool', 'exit 7\n');
  symlinkSync('/usr/bin/true', join(shadowB, 'tool'));

  const shadowEnv = { PATH: `${shadowA}:${shadowB}` };
  const shadowLaunch = backgroundInvocation('tool', [], { env: shadowEnv });
  const shadowRes = spawnSync(shadowLaunch.command, shadowLaunch.args, { env: shadowEnv });
  assert.equal(spawnErrorCode(shadowRes.error), 'ENOEXEC');

  const crlf = makeExecutable(dir, 'crlf', '#!/bin/sh\r\nexit 0\r\n');
  const crlfLaunch = backgroundInvocation(crlf, [], { env: {} });
  const crlfRes = spawnSync(crlfLaunch.command, crlfLaunch.args, { env: {} });
  assert.equal(spawnErrorCode(crlfRes.error), 'ENOENT');

  if (process.getuid?.() !== 0) {
    const execOnly = makeExecutable(dir, 'exec-only', 'exit 0\n', 0o111);
    t.after(() => {
      try {
        chmodSync(execOnly, 0o755);
      } catch {
        // Best-effort cleanup before temp dir removal.
      }
    });
    const execOnlyLaunch = backgroundInvocation(execOnly, [], { env: {} });
    const execOnlyRes = spawnSync(execOnlyLaunch.command, execOnlyLaunch.args, { env: {} });
    assert.equal(spawnErrorCode(execOnlyRes.error), 'ENOEXEC');
  }

  const otherParent = join(dir, 'other');
  const otherSub = join(otherParent, 'sub');
  mkdirSync(otherSub, { recursive: true });
  makeExecutable(otherParent, 'sym', 'exit 9\n');
  symlinkSync('/usr/bin/true', join(dir, 'sym'));
  symlinkSync(otherSub, join(dir, 'link'));
  const symLaunch = backgroundInvocation('link/../sym', [], { cwd: dir, env: {} });
  const symRes = spawnSync(symLaunch.command, symLaunch.args, { cwd: dir, env: {} });
  assert.equal(spawnErrorCode(symRes.error), 'ENOEXEC');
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
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('DYLD_')),
  );
  const launch = backgroundInvocation(process.execPath, ['-e', probeScript], { env: cleanEnv });
  const child = spawn(launch.command, launch.args, {
    env: cleanEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

    // Direct spawn verifies applyBackgroundPriority nice inheritance without
    // racing taskpolicy's POSIX_SPAWN_SETEXEC image swap on macOS.
    const directChild = spawn(process.execPath, ['-e', probeScript], {
      env: cleanEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    applyBackgroundPriority(directChild);
    let directOut = '';
    directChild.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      directOut += chunk;
    });
    const [directCode] = await new Promise<[number | null, NodeJS.Signals | null]>(
      (resolve, reject) => {
        directChild.once('error', reject);
        directChild.once('close', (code, sig) => {
          resolve([code, sig]);
        });
      },
    );
    assert.equal(directCode, 42);
    const directReport = JSON.parse(directOut.trim()) as {
      nice: number;
      grandchild: { nice: number };
    };
    assert.equal(directReport.nice, expectedNice);
    assert.equal(directReport.grandchild.nice, expectedNice);
  } else {
    assert.equal(report.nice, expectedNice);
    assert.equal(report.grandchild.nice, expectedNice);
  }

  // Verify SIGTERM reaches the child directly with no lingering wrapper.
  const termLaunch = backgroundInvocation(
    process.execPath,
    [
      '-e',
      'process.on("SIGTERM", () => { process.stdout.write("terminated"); process.exit(0); }); process.stdout.write("ready\\n"); setInterval(() => {}, 1000);',
    ],
    { env: cleanEnv },
  );
  const termChild = spawn(termLaunch.command, termLaunch.args, {
    env: cleanEnv,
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
