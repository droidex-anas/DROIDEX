import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AgentProcessMonitor,
  IDLE_TICK_MS,
  QUIET_TICK_MS,
  TICK_MS,
} from './AgentProcessMonitor.js';
import type { ProcessRecord } from './processTree.js';

const providerRow: ProcessRecord = {
  pid: 600,
  ppid: 1,
  startedAt: 0,
  command: '/usr/local/bin/droid exec',
};

const activeRows: ProcessRecord[] = [
  providerRow,
  { pid: 700, ppid: 600, startedAt: 0, command: '/bin/zsh -c npm run dev' },
  { pid: 800, ppid: 700, startedAt: 0, command: 'node /w/node_modules/.bin/vite' },
];

test('a quiet provider skips port scans, backs off to QUIET_TICK_MS, and wakes immediately on activity', async () => {
  let rows: ProcessRecord[] = [providerRow];
  let now = 100_000;
  let portScans = 0;
  const delays: number[] = [];
  let held: Array<() => void> = [];

  const monitor = new AgentProcessMonitor({
    listProcesses: async () => rows,
    listWorkingDirectories: async () => new Map(),
    listListeningPorts: async () => {
      portScans += 1;
      return new Map([[800, [5173]]]);
    },
    kill: () => undefined,
    emit: () => undefined,
    scheduleKillPoll: (cb) => {
      setImmediate(cb);
      return { cancel() {} };
    },
    schedule: (cb, ms) => {
      delays.push(ms);
      held.push(cb);
      return {
        cancel() {
          held = held.filter((item) => item !== cb);
        },
      };
    },
    now: () => now,
  });

  const fire = async () => {
    const pending = held;
    held = [];
    for (const cb of pending) cb();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };

  try {
    monitor.track('app-1', 600, () => true);
    assert.equal(delays.at(-1), TICK_MS);

    // First scan records the root start time with no descendants: skips lsof.
    await fire();
    assert.equal(portScans, 0);
    assert.equal(delays.at(-1), TICK_MS);

    // Past the activity window with zero descendants: drops to QUIET_TICK_MS and skips lsof.
    now += 70_000;
    await fire();
    assert.equal(portScans, 0);
    assert.equal(delays.at(-1), QUIET_TICK_MS);

    // Turn activity immediately re-arms at TICK_MS without waiting a full quiet interval.
    monitor.noteActivity();
    assert.equal(delays.at(-1), TICK_MS);
    assert.equal(held.length, 1);

    // Discovering a work descendant runs lsof on that tick and keeps TICK_MS for a fresh window.
    rows = activeRows;
    now += 70_000;
    await fire();
    assert.equal(portScans, 1);
    assert.equal(delays.at(-1), TICK_MS);
    assert.deepEqual(monitor.processesFor('app-1')[0]?.ports, [5173]);

    // A stable tree with live descendants drops to IDLE_TICK_MS instead of QUIET_TICK_MS.
    now += 70_000;
    await fire();
    assert.equal(delays.at(-1), IDLE_TICK_MS);
  } finally {
    monitor.dispose();
  }
});

test('active turns keep TICK_MS, retryable delivery stays at IDLE_TICK_MS, and fresh ownership wakes a quiet monitor', async () => {
  let rows: ProcessRecord[] = [providerRow];
  let now = 100_000;
  let activeTurns = true;
  let failSnapshot = false;
  const delays: number[] = [];
  let held: Array<() => void> = [];

  const monitor = new AgentProcessMonitor({
    listProcesses: async () => rows,
    listWorkingDirectories: async () => new Map(),
    listListeningPorts: async () => new Map(),
    kill: () => undefined,
    emit: () => undefined,
    onSnapshotChanged: () => {
      if (failSnapshot) throw new Error('disk full');
    },
    hasActiveTurns: () => activeTurns,
    scheduleKillPoll: (cb) => {
      setImmediate(cb);
      return { cancel() {} };
    },
    schedule: (cb, ms) => {
      delays.push(ms);
      held.push(cb);
      return {
        cancel() {
          held = held.filter((item) => item !== cb);
        },
      };
    },
    now: () => now,
  });

  const fire = async () => {
    const pending = held;
    held = [];
    for (const cb of pending) cb();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };

  try {
    monitor.track('app-1', 600, () => true);
    await fire();

    // Even past the 60s activity window, an active turn never drops to QUIET_TICK_MS.
    now += 90_000;
    await fire();
    assert.equal(delays.at(-1), TICK_MS);

    // Once the turn finishes with a dirty snapshot, retry caps at IDLE_TICK_MS instead of QUIET_TICK_MS.
    activeTurns = false;
    failSnapshot = true;
    monitor.track('app-2', 601, () => true);
    rows = [providerRow, { pid: 601, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec' }];
    await fire();
    now += 90_000;
    await fire();
    assert.equal(delays.at(-1), IDLE_TICK_MS);

    // Once persistence succeeds and nothing is running, cadence drops to QUIET_TICK_MS.
    failSnapshot = false;
    await fire();
    assert.equal(delays.at(-1), QUIET_TICK_MS);

    // A fresh ownership probe spotting a live descendant wakes the quiet monitor back to TICK_MS.
    rows = [...rows, { pid: 700, ppid: 600, startedAt: now, command: 'node server.js' }];
    assert.equal(await monitor.hasOwnedProcesses('app-1'), true);
    assert.equal(delays.at(-1), TICK_MS);
  } finally {
    monitor.dispose();
  }
});

test('processes that rewrite argv or carry Unicode args stay tracked and never store commands in snapshotPids', async () => {
  let table: ProcessRecord[] = [
    { pid: 600, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec --token=secret-value' },
    { pid: 800, ppid: 600, startedAt: 0, command: 'npm run dev --label café-🚀' },
  ];
  const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  const monitor = new AgentProcessMonitor({
    listProcesses: () => Promise.resolve(table),
    listWorkingDirectories: () => Promise.resolve(new Map()),
    listListeningPorts: () => Promise.resolve(new Map()),
    kill: (pid, signal) => {
      killed.push([pid, signal]);
      table = table.filter((row) => row.pid !== pid);
    },
    emit: () => undefined,
    schedule: () => ({ cancel: () => undefined }),
    scheduleKillPoll: (cb) => {
      queueMicrotask(cb);
      return { cancel: () => undefined };
    },
    now: () => 10_000,
  });
  try {
    monitor.track('s1', 600, () => true);
    await monitor.scan();
    assert.equal(monitor.processesFor('s1')[0]?.pid, 800);

    // Simulate npm rewriting its own argv in place on macOS without changing PID.
    table = [table[0], { pid: 800, ppid: 600, startedAt: 0, command: 'npm' }];
    await monitor.scan();
    assert.equal(monitor.processesFor('s1')[0]?.pid, 800);
    assert.equal(await monitor.hasOwnedProcesses('s1'), true);
    for (const entry of monitor.snapshotPids()) {
      assert.equal('command' in entry, false);
      assert.equal(JSON.stringify(entry).includes('secret-value'), false);
    }

    await monitor.killSession('s1');
    assert.deepEqual(killed, [[800, 'SIGTERM']]);
  } finally {
    monitor.dispose();
  }
});
