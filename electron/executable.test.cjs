const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveExecutable } = require('./executable.cjs');

test('Windows executable resolution searches PATHEXT names on PATH', async () => {
  const attempts = [];
  const found = await resolveExecutable(
    { binaryName: 'gh', commonPaths: [] },
    {
      platform: 'win32',
      env: { PATH: 'C:\\Tools;C:\\Program Files\\GitHub CLI', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
      access: async (candidate) => {
        attempts.push(candidate);
        if (!candidate.endsWith('gh.exe')) throw new Error('missing');
      },
      runFile: async () => ({
        code: 0,
        stdout: 'gh version 2.0.0',
        stderr: '',
        spawnFailed: false,
      }),
    },
  );

  assert.ok(found?.endsWith('gh.exe'));
  assert.ok(attempts.some((candidate) => candidate.endsWith('gh.exe')));
  assert.ok(attempts.findIndex((candidate) => candidate.endsWith('gh.exe')) > -1);
});

test('Windows executable resolution falls back to where.exe', async () => {
  const commands = [];
  const found = await resolveExecutable(
    { binaryName: 'gh', commonPaths: [] },
    {
      platform: 'win32',
      env: { PATH: '', PATHEXT: '.EXE' },
      access: async (candidate) => {
        if (!candidate.startsWith('C:\\')) throw new Error('missing');
      },
      runFile: async (file, args) => {
        commands.push([file, ...args]);
        if (file === 'where.exe') {
          return {
            code: 0,
            stdout: 'C:\\Tools\\gh.cmd\r\nC:\\Program Files\\GitHub CLI\\gh.exe\r\n',
            stderr: '',
            spawnFailed: false,
          };
        }
        if (file.endsWith('.cmd')) return { code: 1, stdout: '', stderr: '', spawnFailed: false };
        return { code: 0, stdout: 'gh version 2.0.0', stderr: '', spawnFailed: false };
      },
    },
  );

  assert.equal(found, 'C:\\Program Files\\GitHub CLI\\gh.exe');
  assert.deepEqual(commands[0], ['where.exe', 'gh']);
});
