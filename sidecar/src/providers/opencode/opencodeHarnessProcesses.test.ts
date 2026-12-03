import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentProcessMonitor } from '../../processes/AgentProcessMonitor.js';
import type { ProcessRecord } from '../../processes/processTree.js';
import { isOpenCodeHarnessProcess } from './opencodeHarnessProcesses.js';

test('the OpenCode control plane is hidden without hiding or sparing its user-work subtree', async () => {
  const rows: ProcessRecord[] = [
    { pid: 600, ppid: 1, startedAt: 0, command: 'opencode acp' },
    { pid: 700, ppid: 600, startedAt: 0, command: 'opencode serve --stdio --port 0' },
    { pid: 710, ppid: 700, startedAt: 0, command: 'opencode-pty daemon --run' },
    { pid: 720, ppid: 710, startedAt: 0, command: 'node dev-server.js' },
  ];
  const killed: number[] = [];
  const monitor = new AgentProcessMonitor({
    listProcesses: async () => rows,
    listWorkingDirectories: async () => new Map(),
    listListeningPorts: async () => new Map(),
    kill: (pid) => {
      killed.push(pid);
      const index = rows.findIndex((row) => row.pid === pid);
      if (index >= 0) rows.splice(index, 1);
    },
    emit: () => undefined,
    schedule: () => ({ cancel: () => undefined }),
    scheduleKillPoll: (callback) => {
      setImmediate(callback);
      return { cancel: () => undefined };
    },
    now: () => 0,
  });
  monitor.setIgnoredCommands('s1', isOpenCodeHarnessProcess);
  monitor.track('s1', 600, () => true);
  assert.equal(await monitor.hasOwnedProcesses('s1'), true);
  await monitor.killSession('s1');
  assert.deepEqual(killed, [720, 710]);
});

test('the control plane is recognized when its executable path contains spaces', () => {
  assert.equal(
    isOpenCodeHarnessProcess('/opt/Open Code/bin/opencode serve --stdio --port 0'),
    'self',
  );
  assert.equal(isOpenCodeHarnessProcess('/opt/Open Code/bin/opencode serve --port 0'), false);
});
