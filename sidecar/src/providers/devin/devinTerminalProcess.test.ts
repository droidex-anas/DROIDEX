import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { constants as osConstants, getPriority, tmpdir } from 'node:os';
import { childEnv } from '../../childEnv.js';
import { DevinTerminalProcess } from './devinTerminalProcess.js';
import { deferred } from '../../testing/deferred.js';
import { collect, fixture } from '../../testing/devinProviderFixture.js';
import { tolerantCommandRunner } from '../../processes/processTree.js';

test('Devin terminals layer session and request variables over the filtered environment', async (t) => {
  const h = await fixture(t);
  const input = {
    ...h.input,
    extraEnv: { USERPROFILE: h.cwd, WORKER_PORT_MIN: '42000', ACP_TEST: 'session-env' },
  };
  for (const resume of [false, true]) {
    const session = resume
      ? await h.provider.resume('devin-one', input)
      : await h.provider.create(input);
    h.sessions.push(session);
    const resultFile = join(h.cwd, 'terminal-result');
    await writeFile(resultFile, '');
    await collect(session.stream('terminal-env'));
    const response = JSON.parse(await readFile(resultFile, 'utf8'));
    assert.equal(response.exit.exitCode, 0);
    assert.deepEqual(JSON.parse(response.output.output), [
      process.env.HOME,
      null,
      h.cwd,
      '42000',
      'terminal-env',
    ]);
    await session.close();
  }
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

test('losing the sidecar reaps the terminal group, background jobs included', async (t) => {
  const ready = deferred<number>();
  const terminal = new DevinTerminalProcess(
    'sleep 30 & echo $!',
    [],
    tmpdir(),
    childEnv(),
    (text) => ready.resolve(Number(text)),
  );
  t.after(() => terminal.stop());
  await terminal.started;
  const pid = await ready.promise;
  assert.equal((await terminal.exited).exitCode, 0);
  assert.equal(terminal.isAlive(), true);
  terminal.child.stdio[3]?.destroy();
  await terminal.closed;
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
