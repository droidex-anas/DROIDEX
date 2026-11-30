import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInstallCommand,
  buildUpdateCommand,
  completedProcessExitCode,
  streamingInvocation,
} from './CliInstaller.js';

test('each install channel maps to its install and update command', () => {
  const script = buildInstallCommand('script');
  assert.equal(script.command, 'sh');
  assert.equal(script.args[0], '-c');
  assert.match(script.args[1] ?? '', /curl -fsSL https:\/\/app\.factory\.ai\/cli/);
  // `&&` chaining means `sh` only runs after a successful curl, so a failed
  // download cannot be reported as a successful install.
  assert.match(script.args[1] ?? '', /curl[^&]*&&[^&]*sh/);
  assert.deepEqual(buildInstallCommand('brew'), {
    command: 'brew',
    args: ['install', '--cask', 'droid'],
  });
  assert.deepEqual(buildInstallCommand('npm'), {
    command: 'npm',
    args: ['install', '-g', '@factory/cli'],
  });

  // An installed CLI updates itself; otherwise the channel installs it again.
  assert.deepEqual(buildUpdateCommand('npm', '/usr/bin/droid', true), {
    command: '/usr/bin/droid',
    args: ['update'],
  });
  assert.deepEqual(buildUpdateCommand('brew', 'droid', false), buildInstallCommand('brew'));
  assert.equal(buildUpdateCommand('npm', 'droid', false).command, 'npm');
});

test('streamingInvocation never enables a generic shell', () => {
  assert.deepEqual(streamingInvocation({ command: '/usr/bin/droid', args: ['update'] }, 'darwin'), {
    command: '/usr/bin/droid',
    args: ['update'],
  });
  assert.deepEqual(
    streamingInvocation(
      { command: 'C:\\npm\\droid.cmd', args: ['update'] },
      'win32',
      'C:\\Windows\\System32\\cmd.exe',
    ),
    {
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', String.raw`"C:\npm\droid.cmd ^^^"update^^^""`],
      windowsVerbatimArguments: true,
    },
  );
  assert.deepEqual(streamingInvocation({ command: 'npm', args: ['install', '-g'] }, 'win32'), {
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', String.raw`"npm ^"install^" ^"-g^""`],
    windowsVerbatimArguments: true,
  });
});

test('signal termination is never reported as installer success', () => {
  assert.equal(completedProcessExitCode(null), 1);
  assert.equal(completedProcessExitCode(0), 0);
  assert.equal(completedProcessExitCode(9), 9);
});
