const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { resolveExecutable, spawnCommand } = require('./executable.cjs');

test('Windows finds a tool by PATHEXT, in PATH and then in its usual places', async () => {
  const installed = new Set();
  const options = {
    platform: 'win32',
    // Git Bash sets SHELL, which must not send the lookup to a POSIX shell.
    env: { PATH: 'C:\\npm;C:\\tools', SHELL: '/usr/bin/bash' },
    access: async (candidate) => {
      if (!installed.has(candidate)) throw new Error('ENOENT');
    },
    runFile: async (file) => {
      assert.ok(installed.has(file), `ran ${file}`);
      return { code: 0, stdout: '' };
    },
  };
  const tool = { binaryName: 'claude', commonPaths: ['C:\\home\\claude', 'C:\\app\\claude.exe'] };
  const find = () => resolveExecutable(tool, options);

  // npm puts a POSIX script of the same name beside the batch file.
  installed.add('C:\\npm\\claude');
  assert.equal(await find(), null);
  for (const file of [
    'C:\\app\\claude.exe',
    'C:\\home\\claude.BAT',
    'C:\\tools\\claude.EXE',
    'C:\\npm\\claude.CMD',
  ]) {
    installed.add(file);
    assert.equal(await find(), file);
  }
  options.env.PATHEXT = '.EXE';
  assert.equal(await find(), 'C:\\tools\\claude.EXE');
});

test('only Windows accepts a file without an executable bit', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'droidex-executable-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = path.join(dir, 'tool.cmd');
  await writeFile(file, '', { mode: 0o644 });
  const find = (platform) =>
    resolveExecutable(
      { binaryName: 'tool', commonPaths: [file] },
      { platform, env: { SHELL: '/bin/sh' }, runFile: async () => ({ code: 0, stdout: '' }) },
    );
  assert.equal(await find('win32'), file);
  if (process.platform !== 'win32') assert.equal(await find('darwin'), null);
});

test('a Windows batch file runs through cmd.exe and refuses arguments that could run a command', () => {
  const shim = 'C:\\Users\\Jane Doe\\npm\\claude.CMD';
  const args = ['mcp', 'add', 'Authorization: Bearer abc'];
  assert.deepEqual(spawnCommand(shim, args, 'win32'), {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/c', 'call', shim, ...args],
  });
  for (const unsafe of ['a&calc', '" & calc', '%PATH%', 'a|b', 'a\nb']) {
    assert.throws(() => spawnCommand(shim, [unsafe], 'win32'), /cannot be given/);
  }

  const direct = { file: 'C:\\gh.exe', args: ['a&b'] };
  assert.deepEqual(spawnCommand(direct.file, direct.args, 'win32'), direct);
  assert.deepEqual(spawnCommand('/bin/tool.cmd', args, 'darwin'), { file: '/bin/tool.cmd', args });
});
