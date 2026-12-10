import assert from 'node:assert/strict';
import test from 'node:test';
import { constants as osConstants, getPriority, tmpdir } from 'node:os';
import { childEnv } from '../../childEnv.js';
import { DevinTerminalProcess } from './devinTerminalProcess.js';
import { deferred } from '../../testing/projectServiceHarness.js';
import { tolerantCommandRunner } from '../../processes/processTree.js';

test('the terminal owner does not rename itself as user work', async (t) => {
  const terminal = new DevinTerminalProcess(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000);'],
    tmpdir(),
    childEnv(),
    () => undefined,
  );
  t.after(() => terminal.stop());
  await terminal.started;
  const command = await tolerantCommandRunner('ps', [
    '-o',
    'command=',
    '-p',
    String(terminal.child.pid),
  ]);
  const ownerCommand = command.trim();
  assert.notEqual(ownerCommand, '');
  assert.doesNotMatch(ownerCommand, /^devin-terminal(?:\s|$)/);
});

test('a dead terminal owner never signals its recycled process group', async (t) => {
  const terminal = new DevinTerminalProcess(
    process.execPath,
    ['-e', "process.kill(0, 'SIGKILL')"],
    tmpdir(),
    childEnv(),
    () => undefined,
  );
  t.after(() => terminal.stop());
  await terminal.started.catch(() => undefined);
  await terminal.closed;
  assert.equal((await terminal.exited).signal, 'SIGKILL');
  assert.equal(terminal.isAlive(), false);
  const signal = t.mock.method(process, 'kill', () => true);
  await terminal.stop();
  assert.equal(signal.mock.callCount(), 0);
});

test('losing the sidecar IPC connection reaps the terminal group', async (t) => {
  const ready = deferred<number>();
  const terminal = new DevinTerminalProcess(
    process.execPath,
    ['-e', 'process.stdout.write(String(process.pid)); setInterval(() => {}, 1000);'],
    tmpdir(),
    childEnv(),
    (text) => ready.resolve(Number(text)),
  );
  t.after(() => terminal.stop());
  await terminal.started;
  const pid = await ready.promise;
  terminal.child.disconnect();
  await terminal.stop();
  const status = await tolerantCommandRunner('ps', ['-o', 'stat=', '-p', String(pid)]);
  assert.match(status.trim(), /^(?:Z.*)?$/);
});

test('commands spawned through DevinTerminalProcess inherit lowered OS priority', async (t) => {
  let output = '';
  const cleanEnv = Object.fromEntries(
    Object.entries(childEnv()).filter(([key]) => !key.startsWith('DYLD_')),
  );
  const terminal = new DevinTerminalProcess(
    process.execPath,
    [
      '-e',
      'const {execFileSync}=require("node:child_process");const {getPriority}=require("node:os");const pri=process.platform==="darwin"?Number(execFileSync("ps",["-o","pri=","-p",String(process.pid)],{encoding:"utf8"}).trim()):null;process.stdout.write(JSON.stringify({nice:getPriority(0),pri}));',
    ],
    tmpdir(),
    cleanEnv,
    (chunk) => {
      output += chunk;
    },
  );
  t.after(() => terminal.stop());
  await terminal.started;
  const exit = await terminal.exited;
  assert.equal(exit.exitCode, 0);

  const report = JSON.parse(output.trim()) as { nice: number; pri: number | null };
  const expectedNice = Math.max(getPriority(0), osConstants.priority.PRIORITY_BELOW_NORMAL);
  if (process.platform === 'darwin') {
    assert.ok(
      report.pri !== null && report.pri <= 20,
      `expected Utility QoS pri <= 20, got ${String(report.pri)}`,
    );
  } else {
    assert.equal(report.nice, expectedNice);
  }
});
