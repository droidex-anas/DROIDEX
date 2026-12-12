import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AgentProcessMonitor,
  IDLE_TICK_MS,
  QUIET_TICK_MS,
  TICK_MS,
} from './AgentProcessMonitor.js';
import { killDroidBackgroundProcess } from '../providers/droid/droidBackgroundProcesses.js';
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

test('managed descendants stop via daemon callback and untracking one managed root never leaks rows to raw-PID cleanup or journal', async () => {
  let table: ProcessRecord[] = [
    { pid: 100, ppid: 1, startedAt: 0, command: '/bin/sh -c "node server.js"' },
    { pid: 101, ppid: 100, startedAt: 0, command: 'node server.js' },
    { pid: 200, ppid: 1, startedAt: 0, command: 'node other-bg.js' },
  ];
  const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  const terminated: string[] = [];
  let root1Alive = true;
  let root2Alive = true;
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
    monitor.track('s1', 100, () => root1Alive, {
      kind: 'work',
      startedAt: 0,
      terminate: () => {
        terminated.push('bg-1');
        return Promise.resolve(true);
      },
    });
    monitor.track('s1', 200, () => root2Alive, {
      kind: 'work',
      startedAt: 0,
      terminate: () => {
        terminated.push('bg-2');
        root2Alive = false;
        table = table.filter((row) => row.pid !== 200);
        return Promise.resolve(true);
      },
    });
    await monitor.scan();
    // Shell wrapper 100 is hidden in presentation; displayed row is descendant 101.
    assert.deepEqual(
      monitor.processesFor('s1').map((p) => p.pid),
      [101, 200],
    );

    // Mock PID 101 reused by an unrelated process within the start-time window, then Stop it.
    table = [
      table[0],
      { pid: 101, ppid: 1, startedAt: 500, command: 'unrelated-reused-descendant' },
      table[2],
    ];
    assert.equal(await monitor.stop('s1', 101), true);
    assert.deepEqual(terminated, ['bg-1']);
    assert.deepEqual(killed, []);

    // Untrack root 100 while root 200 remains tracked, then mock PID 100/101 reuse.
    root1Alive = false;
    monitor.untrack(100, 's1');
    table = [
      { pid: 100, ppid: 1, startedAt: 500, command: 'unrelated-reused-root' },
      { pid: 101, ppid: 100, startedAt: 500, command: 'unrelated-reused-child' },
      { pid: 200, ppid: 1, startedAt: 0, command: 'node other-bg.js' },
    ];
    assert.deepEqual(monitor.snapshotPids(), []);
    assert.equal(await monitor.stop('s1', 101), false);
    await monitor.killSession('s1');
    assert.deepEqual(terminated, ['bg-1', 'bg-2']);
    assert.deepEqual(killed, []);
  } finally {
    monitor.dispose();
  }
});

test('killSession rejects and retains ownership when daemon background termination fails or returns false while alive', async () => {
  const table: ProcessRecord[] = [
    { pid: 300, ppid: 1, startedAt: 0, command: 'node stubborn-server.js' },
  ];
  const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  const monitor = new AgentProcessMonitor({
    listProcesses: () => Promise.resolve(table),
    listWorkingDirectories: () => Promise.resolve(new Map()),
    listListeningPorts: () => Promise.resolve(new Map()),
    kill: (pid, signal) => {
      killed.push([pid, signal]);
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
    // Case 1: daemon RPC rejects through killDroidBackgroundProcess.
    const rejectingSession = {
      killBackgroundProcess: () => Promise.reject(new Error('daemon busy')),
    } as unknown as Parameters<typeof killDroidBackgroundProcess>[0];
    const killViaDaemon = killDroidBackgroundProcess(rejectingSession);
    monitor.track('s-reject', 300, () => true, {
      kind: 'work',
      startedAt: 0,
      terminate: () => killViaDaemon('bg-300'),
    });
    await assert.rejects(monitor.killSession('s-reject'), /daemon busy/);
    assert.equal(await monitor.hasOwnedProcesses('s-reject'), true);
    assert.deepEqual(killed, []);

    // Case 2: terminate returns false while the tracked root is still alive.
    monitor.track('s-false', 300, () => true, {
      kind: 'work',
      startedAt: 0,
      terminate: () => Promise.resolve(false),
    });
    await assert.rejects(monitor.killSession('s-false'), /did not terminate/);
    assert.equal(await monitor.hasOwnedProcesses('s-false'), true);
    assert.deepEqual(killed, []);
  } finally {
    monitor.dispose();
  }
});

test('stop on cached managed descendant or root never terminates a replacement daemon job reusing its PID before next scan', async () => {
  const terminated: string[] = [];
  const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  let table: ProcessRecord[] = [
    { pid: 100, ppid: 1, startedAt: 0, command: 'sh -c "node app.js"' },
    { pid: 101, ppid: 100, startedAt: 0, command: 'node app.js' },
  ];
  const monitor = new AgentProcessMonitor({
    listProcesses: () => Promise.resolve(table),
    listWorkingDirectories: () => Promise.resolve(new Map()),
    listListeningPorts: () => Promise.resolve(new Map()),
    kill: (pid, signal) => {
      killed.push([pid, signal]);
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
    let job1Alive = true;
    monitor.track('s1', 100, () => job1Alive, {
      kind: 'work',
      startedAt: 0,
      terminate: () => {
        terminated.push('bg-old');
        return Promise.resolve(true);
      },
    });
    await monitor.scan();
    assert.deepEqual(
      monitor.processesFor('s1').map((p) => p.pid),
      [101],
    );

    // Job 1 exits and replacement job 2 reuses PID 100 before the next scan.
    job1Alive = false;
    monitor.track('s1', 100, () => true, {
      kind: 'work',
      startedAt: 500,
      terminate: () => {
        terminated.push('bg-replacement');
        return Promise.resolve(true);
      },
    });
    assert.equal(await monitor.stop('s1', 101), false);
    assert.equal(await monitor.stop('s1', 100), false);
    assert.deepEqual(terminated, []);
    assert.deepEqual(killed, []);

    // Once the next scan observes job 2, stopping its scanned row terminates job 2.
    table = [{ pid: 100, ppid: 1, startedAt: 500, command: 'node replacement.js' }];
    await monitor.scan();
    assert.equal(await monitor.stop('s1', 100), true);
    assert.deepEqual(terminated, ['bg-replacement']);
    assert.deepEqual(killed, []);
  } finally {
    monitor.dispose();
  }
});
