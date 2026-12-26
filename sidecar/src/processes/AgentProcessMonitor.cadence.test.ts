import assert from 'node:assert/strict';
import test from 'node:test';

import { AgentProcessMonitor } from './AgentProcessMonitor.js';
import { killDroidBackgroundProcess } from '../providers/droid/droidBackgroundProcesses.js';
import type { AgentProcess } from '@droidex/protocol';
import type { ProcessRecord } from './processTree.js';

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
    const displayed = monitor.processesFor('s1');
    assert.deepEqual(
      displayed.map((p) => p.pid),
      [101, 200],
    );
    const managedId101 = displayed[0]?.managedId;
    assert.ok(managedId101);

    // Mock PID 101 reused by an unrelated process within the start-time window, then Stop it.
    table = [
      table[0],
      { pid: 101, ppid: 1, startedAt: 500, command: 'unrelated-reused-descendant' },
      table[2],
    ];
    assert.equal(await monitor.stop('s1', 101, managedId101), true);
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
    assert.equal(await monitor.stop('s1', 101, managedId101), false);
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

test('managedId blocks stale or cross-restart Stops across PID reuse before scan, after scan, and on OS descendants', async () => {
  const terminated: string[] = [];
  const killed: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  const published: AgentProcess[][] = [];
  let table: ProcessRecord[] = [
    { pid: 100, ppid: 1, startedAt: 0, command: 'sh -c "node worker.js"' },
    { pid: 101, ppid: 100, startedAt: 0, command: 'node worker.js' },
  ];
  const makeMonitor = (collectEmit = false) =>
    new AgentProcessMonitor({
      listProcesses: () => Promise.resolve(table),
      listWorkingDirectories: () => Promise.resolve(new Map()),
      listListeningPorts: () => Promise.resolve(new Map()),
      kill: (pid, signal) => {
        killed.push([pid, signal]);
      },
      emit: (_appSessionId, processes) => {
        if (collectEmit) published.push(processes);
      },
      schedule: () => ({ cancel: () => undefined }),
      scheduleKillPoll: (cb) => {
        queueMicrotask(cb);
        return { cancel: () => undefined };
      },
      now: () => 10_000,
    });

  const monitor = makeMonitor(true);
  const restarted = makeMonitor();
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
    const job1Row = published[0]?.[0];
    assert.equal(job1Row?.pid, 101);
    assert.ok(job1Row?.managedId);

    // Job 1 exits and replacement job 2 reuses PID 100 within the ps rounding window (500ms).
    job1Alive = false;
    let job2Alive = true;
    monitor.track('s1', 100, () => job2Alive, {
      kind: 'work',
      startedAt: 500,
      terminate: () => {
        terminated.push('bg-replacement');
        job2Alive = false;
        return Promise.resolve(true);
      },
    });
    // Pre-scan stale Stop on cached descendant or root is rejected.
    assert.equal(await monitor.stop('s1', 101, job1Row.managedId), false);
    assert.equal(await monitor.stop('s1', 100, job1Row.managedId), false);
    assert.equal(terminated.length, 0);

    // Next scan publishes the replacement row with a new managedId and refreshed startedAt.
    table = [{ pid: 100, ppid: 1, startedAt: 500, command: 'node worker.js' }];
    await monitor.scan();
    const job2Row = published[1]?.[0];
    assert.equal(job2Row?.pid, 100);
    assert.equal(job2Row?.startedAt, 500);
    assert.ok(job2Row?.managedId);
    assert.notEqual(job2Row.managedId, job1Row.managedId);

    // Post-scan stale/missing managedId fails; fresh managedId terminates job 2.
    assert.equal(await monitor.stop('s1', 100, job1Row.managedId), false);
    assert.equal(await monitor.stop('s1', 100), false);
    assert.equal(await monitor.stop('s1', 100, job2Row.managedId), true);
    assert.deepEqual(terminated, ['bg-replacement']);

    // A stale managedId never kills an OS-owned descendant later reusing PID 100.
    monitor.untrack(100, 's1');
    monitor.track('s1', 90, () => true);
    table = [
      { pid: 90, ppid: 1, startedAt: 0, command: 'claude' },
      { pid: 100, ppid: 90, startedAt: 500, command: 'node worker.js' },
    ];
    await monitor.scan();
    assert.equal(monitor.processesFor('s1')[0]?.managedId, undefined);
    assert.equal(await monitor.stop('s1', 100, job2Row.managedId), false);

    // A Stop queued before a sidecar restart never collides with a fresh monitor instance.
    table = [{ pid: 100, ppid: 1, startedAt: 0, command: 'node worker.js' }];
    restarted.track('s1', 100, () => true, {
      kind: 'work',
      startedAt: 0,
      terminate: () => {
        terminated.push('bg-after-restart');
        return Promise.resolve(true);
      },
    });
    await restarted.scan();
    const afterRestartId = restarted.processesFor('s1')[0]?.managedId;
    assert.ok(afterRestartId);
    assert.notEqual(afterRestartId, job1Row.managedId);
    assert.equal(await restarted.stop('s1', 100, job1Row.managedId), false);
    assert.equal(await restarted.stop('s1', 100, afterRestartId), true);
    assert.deepEqual(terminated, ['bg-replacement', 'bg-after-restart']);
    assert.deepEqual(killed, []);
  } finally {
    monitor.dispose();
    restarted.dispose();
  }
});
