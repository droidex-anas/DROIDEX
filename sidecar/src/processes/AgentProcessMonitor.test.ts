import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AgentProcessMonitor,
  IDLE_TICK_MS,
  TICK_MS,
  type AgentProcessMonitorDependencies,
} from './AgentProcessMonitor.js';
import { commandLineContains } from '@droidex/protocol';
import type { ProcessRecord } from './processTree.js';

function harness(
  rows: ProcessRecord[],
  ports = new Map<number, number[]>(),
  overrides: Partial<AgentProcessMonitorDependencies> = {},
) {
  const emitted: Array<[string, unknown]> = [];
  const killed: Array<[number, string]> = [];
  let timers: Array<() => void> = [];
  let time = 100_000;
  const monitor = new AgentProcessMonitor({
    listProcesses: async () => rows,
    listWorkingDirectories: async () => new Map(),
    listListeningPorts: async () => ports,
    kill: (pid, signal) => {
      killed.push([pid, signal]);
      rows = rows.filter((r) => r.pid !== pid);
    },
    emit: (id, processes) => emitted.push([id, processes]),
    // The kill grace poll always fires immediately here; `kill` above drops
    // the pid from the table so the poll sees it gone.
    scheduleKillPoll: (cb) => {
      setImmediate(cb);
      return { cancel() {} };
    },
    schedule: (cb, ms) => {
      // Only the scan tick is held for `tick()`; the kill grace and the 150ms
      // liveness polls inside it fire immediately, and `kill` above drops the
      // pid from the table so a poll sees it gone.
      if (ms !== TICK_MS) {
        setImmediate(cb);
        return { cancel() {} };
      }
      timers.push(cb);
      return {
        cancel() {
          timers = timers.filter((t) => t !== cb);
        },
      };
    },
    now: () => time,
    ...overrides,
  });
  const tick = async () => {
    const pending = timers;
    timers = [];
    for (const cb of pending) cb();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };
  return {
    monitor,
    emitted,
    killed,
    tick,
    advance: (ms: number) => {
      time += ms;
    },
    setRows: (r: ProcessRecord[]) => {
      rows = r;
    },
  };
}

const rows: ProcessRecord[] = [
  { pid: 600, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec' },
  { pid: 700, ppid: 600, startedAt: 0, command: '/bin/zsh -c npm run dev' },
  { pid: 800, ppid: 700, startedAt: 0, command: 'node /w/node_modules/.bin/vite' },
];

test('a stable process tree drops to the idle cadence after the activity window', async () => {
  const delays: number[] = [];
  let held: Array<() => void> = [];
  const h = harness(rows, new Map(), {
    schedule: (cb, ms) => {
      if (ms === TICK_MS || ms === IDLE_TICK_MS) {
        delays.push(ms);
        held.push(cb);
        return {
          cancel() {
            held = held.filter((x) => x !== cb);
          },
        };
      }
      setImmediate(cb);
      return { cancel() {} };
    },
  });
  const fire = async () => {
    const pending = held;
    held = [];
    for (const cb of pending) cb();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };

  h.monitor.track('app-1', 600, () => true);
  assert.equal(delays.at(-1), TICK_MS);
  // Discovery of the first descendants counts as activity and keeps the fast
  // cadence; only a scan with nothing new, past the window, may idle.
  h.advance(70_000);
  await fire();
  assert.equal(delays.at(-1), TICK_MS);
  h.advance(70_000);
  await fire();
  assert.equal(delays.at(-1), IDLE_TICK_MS);
});

test('unobserved recycled providers and stale cleanup cannot take another session’s processes', async () => {
  const h = harness(rows);
  let providerAlive = true;
  h.monitor.track('s1', 600, () => providerAlive);
  h.advance(10_000);
  providerAlive = false;
  h.setRows(rows.map((row) => ({ ...row, startedAt: 50_000 })));
  assert.equal(await h.monitor.adoptDescendantsAsRoots('s1', 600), false);
  await h.monitor.killSession('s1');
  assert.deepEqual(h.killed, []);

  h.monitor.track('s2', 600, () => true);
  await h.monitor.scan();
  h.monitor.untrack(600, 's1');
  assert.equal(h.monitor.hasProcesses('s2'), true);
  assert.equal(h.monitor.snapshotPids()[0]?.appSessionId, 's2');
  h.monitor.dispose();
});

test('second-granular startedAt jitter does not re-emit an unchanged list', async () => {
  const h = harness(rows);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);

  // Same processes, `ps etime` rounding read them 700ms later.
  h.setRows(rows.map((row) => ({ ...row, startedAt: row.startedAt + 700 })));
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);

  // A new descendant on a recycled pid, not a replacement provider.
  h.setRows(rows.map((row) => (row.pid === 800 ? { ...row, startedAt: 9000 } : row)));
  await h.monitor.scan();
  assert.equal(h.emitted.length, 2);
  assert.equal(h.monitor.processesFor('s1')[0]?.startedAt, 9000);
});

test('scan hides shell wrappers, emits once per change, and attaches ports', async () => {
  const wrapper = '/bin/bash --login -o pipefail -ec npm run dev';
  const h = harness(
    rows.map((row) => (row.pid === 700 ? { ...row, command: wrapper } : row)),
    new Map([[800, [5173]]]),
  );
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);
  assert.deepEqual(h.emitted[0], [
    's1',
    [
      {
        pid: 800,
        name: 'vite',
        command: 'node /w/node_modules/.bin/vite',
        originCommand: wrapper,
        startedAt: 0,
        ports: [5173],
      },
    ],
  ]);
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);
  const fishWrapper = '/bin/fish --command=npm run dev';
  h.setRows(rows.map((row) => (row.pid === 700 ? { ...row, command: fishWrapper } : row)));
  await h.monitor.scan();
  assert.deepEqual(
    h.monitor.processesFor('s1').map((row) => row.originCommand),
    [fishWrapper],
  );
});

test('a process names the command the agent ran, not a supervisor or package-manager shell', async () => {
  const command = '/bin/bash -c npm run dev';
  const h = harness([
    rows[0],
    { pid: 650, ppid: 600, startedAt: 0, command: '/bin/bash -c exec "$@"' },
    { pid: 700, ppid: 650, startedAt: 0, command },
    { pid: 710, ppid: 700, startedAt: 0, command: 'node /usr/bin/npm run dev' },
    { pid: 720, ppid: 710, startedAt: 0, command: 'sh -c vite' },
    { pid: 800, ppid: 720, startedAt: 0, command: 'node /w/node_modules/.bin/vite' },
  ]);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.deepEqual(
    h.monitor.processesFor('s1').map((row) => [row.pid, row.originCommand]),
    [
      [710, command],
      [800, command],
    ],
  );
});

test('processes younger than MIN_AGE_MS are not shown yet', async () => {
  const young = rows.map((r) => (r.pid === 800 ? { ...r, startedAt: 99_500 } : r));
  const h = harness(young);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  // The first publication always goes out so the root reaches the reap
  // journal, but it carries nothing yet.
  assert.deepEqual(h.emitted, [['s1', []]]);
  // A shell wrapper and a process too young to publish are nothing the user
  // could stop, so nothing that may hold the session open.
  assert.equal(h.monitor.hasProcesses('s1'), false);
  // Droid's command supervisor replaces a `sleep 2` every two seconds; one
  // must never live long enough to show.
  h.advance(2000);
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);
  h.advance(1000);
  await h.monitor.scan();
  assert.equal(h.emitted.length, 2);
});

test('fresh work discovery protects infants while excluding provider plumbing', async () => {
  const h = harness([rows[0]], new Map(), {
    listWorkingDirectories: async () => new Map([[800, '/repo/wt']]),
  });
  h.monitor.track('s1', 600, () => true);
  h.monitor.setIgnoredCommands('s1', (command) => command === 'mcp-server');
  await h.monitor.scan();
  const mcp = { pid: 700, ppid: 600, startedAt: 99_500, command: 'mcp-server' };
  const worker = { pid: 710, ppid: 700, startedAt: 99_500, command: 'mcp-worker' };
  const server = { pid: 800, ppid: 600, startedAt: 99_500, command: 'node server.js' };
  const plumbing = [rows[0], mcp, worker];
  h.setRows([...plumbing, server]);
  try {
    assert.equal(h.monitor.hasProcesses('s1'), false);
    assert.equal(await h.monitor.hasOwnedProcesses('s1'), true);
    assert.equal(await h.monitor.usesWorktree('/repo/wt'), true);
    h.setRows(plumbing);
    assert.equal(await h.monitor.hasOwnedProcesses('s1'), false);
    assert.equal(await h.monitor.usesWorktree('/repo/wt'), false);
  } finally {
    h.monitor.dispose();
  }
});

test('a utility terminal process outside agent ownership pins its checkout', async () => {
  const terminal = { pid: 900, ppid: 1, startedAt: 0, command: '/bin/zsh' };
  const h = harness([terminal], new Map(), {
    listWorkingDirectories: async (pids) =>
      new Map(pids.includes(terminal.pid) ? [[terminal.pid, '/repo/wt']] : []),
  });
  assert.equal(await h.monitor.usesWorktree('/repo/wt'), true);
});

test('a tracked root with no visible descendants still emits once', async () => {
  const h = harness([{ pid: 600, ppid: 1, startedAt: 90_000, command: 'droid' }], new Map(), {
    scheduleKillPoll: () => {
      throw new Error('an idle provider must not wait for kill grace');
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.deepEqual(h.emitted, [['s1', []]]);
  // ...and does not repeat it every tick.
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);
  await h.monitor.killSession('s1');
});

test('stop kills only a pid in the session snapshot whose identity still matches', async () => {
  const h = harness(rows);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.equal(await h.monitor.stop('s1', 4242), false);
  // The snapshot's pid now belongs to an unrelated process.
  h.setRows([rows[0], { pid: 800, ppid: 1, startedAt: 50_000, command: 'unrelated-service' }]);
  await h.monitor.stop('s1', 800);
  assert.deepEqual(h.killed, []);
  h.setRows(rows);
  await h.monitor.scan();
  assert.equal(await h.monitor.stop('s1', 800), true);
  assert.deepEqual(h.killed[0], [800, 'SIGTERM']);
});

test('overlapping session kills wait for the same process cleanup', async () => {
  let releaseTable: (table: ProcessRecord[]) => void = () => {};
  let discoveryStarted: () => void = () => {};
  const pendingTable = new Promise<ProcessRecord[]>((resolve) => {
    releaseTable = resolve;
  });
  const started = new Promise<void>((resolve) => {
    discoveryStarted = resolve;
  });
  let currentRows = rows;
  let firstRead = true;
  const killed: Array<[number, string]> = [];
  const h = harness(rows, new Map(), {
    listProcesses: () => {
      discoveryStarted();
      if (!firstRead) return Promise.resolve(currentRows);
      firstRead = false;
      return pendingTable;
    },
    listListeningPorts: () => {
      throw new Error('shutdown must not wait for lsof');
    },
    kill: (pid, signal) => {
      killed.push([pid, signal]);
      currentRows = currentRows.filter((row) => row.pid !== pid);
    },
  });
  h.monitor.track('s1', 600, () => true);
  const closing = h.monitor.killSession('s1');
  await started;
  let cleanupFinished = false;
  const overlapping = h.monitor.killSession('s1').then(() => {
    cleanupFinished = true;
  });
  try {
    await Promise.resolve();
    assert.equal(cleanupFinished, false, 'provider cleanup must not overtake the kill pass');
  } finally {
    releaseTable(rows);
    await Promise.all([closing, overlapping]);
    h.monitor.dispose();
  }
  assert.equal(cleanupFinished, true);
  assert.deepEqual(killed, [
    [800, 'SIGTERM'],
    [700, 'SIGTERM'],
  ]);
  assert.deepEqual(h.emitted.at(-1), ['s1', []]);
});

test('hung discovery is aborted within the shutdown budget and retains ownership for retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  let hung = false;
  const reads: AbortSignal[] = [];
  let currentRows = rows;
  const h = harness(rows, new Map(), {
    now: Date.now,
    listProcesses: (signal) => {
      if (hung) {
        if (signal) reads.push(signal);
        return new Promise(() => {});
      }
      return Promise.resolve(currentRows);
    },
    scheduleKillPoll: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      return { cancel: () => clearTimeout(timer) };
    },
    kill: (pid) => {
      currentRows = currentRows.filter((row) => row.pid !== pid);
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  const owned = h.monitor.snapshotPids();
  hung = true;
  const closing = assert.rejects(h.monitor.killSession('s1'), /discovery timed out/);
  for (let elapsed = 0; elapsed <= 3500; elapsed += 50) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(50);
  }
  await closing;
  assert.ok(reads.length > 1);
  assert.ok(reads.every((signal) => signal.aborted));
  assert.deepEqual(h.monitor.snapshotPids(), owned);
  hung = false;
  const retry = h.monitor.killSession('s1');
  for (let elapsed = 0; elapsed <= 3500; elapsed += 50) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(50);
  }
  await retry;
  assert.deepEqual(
    currentRows.map((row) => row.pid),
    [600],
  );
  assert.deepEqual(h.monitor.snapshotPids(), []);
  h.monitor.dispose();
});

test('the grace sweep discovers new descendants and counts process-read time', async () => {
  let now = 100_000;
  let currentRows = [
    ...rows,
    { pid: 610, ppid: 1, startedAt: 0, command: 'droid unused-provider' },
  ];
  const killed: Array<[number, string]> = [];
  const h = harness(rows, new Map(), {
    now: () => now,
    listProcesses: async () => {
      now += 400;
      return currentRows;
    },
    scheduleKillPoll: (callback, ms) => {
      now += ms;
      setImmediate(callback);
      return { cancel() {} };
    },
    kill: (pid, signal) => {
      killed.push([pid, signal]);
      if (pid === 800 && signal === 'SIGTERM') {
        currentRows = [
          ...currentRows,
          { pid: 900, ppid: 800, startedAt: now, command: 'node late-child.js' },
          { pid: 901, ppid: 600, startedAt: now, command: 'node late-sibling.js' },
        ];
      }
    },
  });
  h.monitor.track('s1', 600, () => true);
  h.monitor.track('s1', 610, () => true, { kind: 'provisional' });
  await h.monitor.killSession('s1');
  assert.ok(now - 100_000 <= 3500, 'ps time is part of the grace budget');
  assert.deepEqual(
    killed
      .filter(([, signal]) => signal === 'SIGKILL')
      .map(([pid]) => pid)
      .sort(),
    [610, 700, 800, 900, 901],
  );
  assert.ok(killed.some(([pid, signal]) => pid === 900 && signal === 'SIGTERM'));
  h.monitor.dispose();
});

test('killRecorded only touches pids whose start time still matches, and nothing when ps fails', async () => {
  const h = harness(rows);
  await h.monitor.killRecorded([
    { pid: 800, startedAt: 0 },
    { pid: 700, startedAt: 12345 },
  ]);
  assert.deepEqual(
    h.killed.map(([pid]) => pid),
    [800],
  );

  const unreadable = harness(rows, new Map(), {
    listProcesses: () => Promise.reject(new Error('ps failed')),
  });
  await assert.doesNotReject(() => unreadable.monitor.killRecorded([{ pid: 800, startedAt: 0 }]));
  assert.deepEqual(unreadable.killed, []);
});

test('scan leaves the previous snapshot untouched when listProcesses rejects, and resumes after', async () => {
  let shouldFail = true;
  const h = harness(rows, new Map(), {
    listProcesses: async () => {
      if (!shouldFail) return rows;
      shouldFail = false;
      throw new Error('ps failed');
    },
  });
  h.monitor.track('s1', 600, () => true);

  // A failed scan must not throw, emit, or leave an unhandled rejection.
  await assert.doesNotReject(() => h.monitor.scan());
  assert.equal(h.emitted.length, 0);

  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);
  assert.equal(h.emitted[0][0], 's1');
});

test('a rejecting listListeningPorts leaves the previous snapshot untouched and scan() resolves', async () => {
  let failPorts = false;
  const h = harness(rows, new Map(), {
    listListeningPorts: async () => {
      if (!failPorts) return new Map([[800, [5173]]]);
      failPorts = false;
      throw new Error('lsof failed');
    },
  });
  h.monitor.track('s1', 600, () => true);

  // Tick 1 always refreshes ports; this one succeeds.
  await h.monitor.scan();
  assert.equal(h.emitted.length, 1);
  const snapshotBefore = h.monitor.processesFor('s1');

  // A new descendant forces the next scan to refresh ports too, and that
  // fetch rejects. scanOnce must not throw, and must not commit anything.
  h.setRows([...rows, { pid: 900, ppid: 800, startedAt: 100_000, command: 'node child.js' }]);
  failPorts = true;
  await assert.doesNotReject(() => h.monitor.scan());
  assert.deepEqual(h.monitor.processesFor('s1'), snapshotBefore);
  assert.equal(h.monitor.hasProcesses('s1'), true);
  assert.equal(h.emitted.length, 1, 'no emit from the failed scan');
  await assert.doesNotReject(() => h.monitor.scan());
});

test('stop reports a failed identity check during grace without sending SIGKILL', async () => {
  let calls = 0;
  const h = harness(rows, new Map(), {
    listProcesses: async () => {
      calls += 1;
      if (calls <= 2) return rows; // Initial scan and identity check before SIGTERM.
      throw new Error('ps failed'); // the post-grace SIGKILL survivor check
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();

  await assert.rejects(h.monitor.stop('s1', 800), /ps failed/);
  assert.deepEqual(h.killed, [[800, 'SIGTERM']]);
});

test("an emit that throws for one session doesn't block another session's publish, and is retried", async () => {
  const emitted: Array<[string, unknown]> = [];
  let failEmitFor: string | null = 's1';
  const h = harness(
    [
      { pid: 600, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec' },
      { pid: 700, ppid: 600, startedAt: 0, command: 'node app-a.js' },
      { pid: 610, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec' },
      { pid: 710, ppid: 610, startedAt: 0, command: 'node app-b.js' },
    ],
    new Map(),
    {
      emit: (id, processes) => {
        if (id === failEmitFor) throw new Error('emit failed');
        emitted.push([id, processes]);
      },
    },
  );
  h.monitor.track('s1', 600, () => true);
  h.monitor.track('s2', 610, () => true);

  await h.monitor.scan();
  // Delivery failed, but retirement must still see the authoritative processes,
  // and s2 published in the same tick despite s1 throwing first.
  assert.deepEqual(
    emitted.map(([id]) => id),
    ['s2'],
  );
  assert.equal(h.monitor.processesFor('s1').length, 1);

  failEmitFor = null;
  await h.monitor.scan();
  assert.deepEqual(
    emitted.map(([id]) => id),
    ['s2', 's1'],
  );
});

test('untrack during the in-flight ports scan drops the stale snapshot instead of re-emitting it', async () => {
  let portsCallCount = 0;
  let resolvePorts: (map: Map<number, number[]>) => void = () => {};
  const h = harness(rows, new Map(), {
    listListeningPorts: () => {
      portsCallCount += 1;
      if (portsCallCount === 1) return Promise.resolve(new Map([[800, [5173]]]));
      return new Promise<Map<number, number[]>>((resolve) => {
        resolvePorts = resolve;
      });
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.equal(h.monitor.hasProcesses('s1'), true);

  // A new descendant forces a port refresh, which we hold open.
  h.setRows([...rows, { pid: 900, ppid: 800, startedAt: 100_000, command: 'node child.js' }]);
  const scanPromise = h.monitor.scan();
  await new Promise((r) => setImmediate(r));

  // The session's only root goes away while the ports fetch is still pending.
  h.monitor.untrack(600, 's1');
  assert.deepEqual(h.emitted.at(-1), ['s1', []]);

  resolvePorts(new Map([[800, [5173]]]));
  await scanPromise;

  // The scan must not resurrect or re-emit the snapshot it computed before the untrack.
  assert.equal(h.monitor.hasProcesses('s1'), false);
  assert.deepEqual(h.monitor.processesFor('s1'), []);
  assert.deepEqual(h.emitted.at(-1), ['s1', []]);
});

test('a root added during port discovery survives the stale scan', async () => {
  let releasePorts: (ports: Map<number, number[]>) => void = () => {};
  let portsStarted: () => void = () => {};
  const pendingPorts = new Promise<Map<number, number[]>>((resolve) => {
    releasePorts = resolve;
  });
  const started = new Promise<void>((resolve) => {
    portsStarted = resolve;
  });
  const h = harness(rows, new Map(), {
    listListeningPorts: () => {
      portsStarted();
      return pendingPorts;
    },
  });
  h.monitor.track('s1', 600, () => true);
  const scan = h.monitor.scan();
  await started;
  h.monitor.track('s2', 610, () => true);
  releasePorts(new Map());
  await scan;
  assert.deepEqual(h.emitted, []);

  h.setRows([
    ...rows,
    { pid: 610, ppid: 1, startedAt: 0, command: 'droid' },
    { pid: 810, ppid: 610, startedAt: 0, command: 'node server.js' },
  ]);
  await h.monitor.scan();
  assert.deepEqual(
    h.monitor.processesFor('s2').map((entry) => entry.pid),
    [810],
  );
  h.monitor.dispose();
});

test('a replaced root cannot inherit an in-flight process table', async () => {
  let releaseTable: (table: ProcessRecord[]) => void = () => {};
  let table = new Promise<ProcessRecord[]>((resolve) => {
    releaseTable = resolve;
  });
  const h = harness(rows, new Map(), { listProcesses: () => table });
  h.monitor.track('s1', 600, () => true);
  const scan = h.monitor.scan();
  h.monitor.untrack(600, 's1');
  h.monitor.track('s2', 600, () => true);
  releaseTable(rows);
  await scan;
  assert.deepEqual(h.monitor.processesFor('s2'), []);
  assert.deepEqual(h.emitted, [['s1', []]]);

  table = Promise.resolve([
    { pid: 600, ppid: 1, startedAt: 50_000, command: 'droid' },
    { pid: 810, ppid: 600, startedAt: 50_000, command: 'node server.js' },
  ]);
  await h.monitor.scan();
  assert.deepEqual(
    h.monitor.processesFor('s2').map((entry) => entry.pid),
    [810],
  );
  h.monitor.dispose();
});

test('adopted roots survive the root that spawned them and still belong to the session', async () => {
  const h = harness(rows);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();

  // What compaction does: re-root the old provider's children, then drop it.
  await h.monitor.adoptDescendantsAsRoots('s1', 600);
  h.monitor.untrack(600, 's1');
  h.setRows(
    rows
      .filter((row) => row.pid !== 600)
      .map((row) => (row.ppid === 600 ? { ...row, ppid: 1 } : row)),
  );
  await h.monitor.scan();

  assert.deepEqual(
    h.monitor.processesFor('s1').map((entry) => entry.pid),
    [800],
  );
  assert.equal(h.monitor.hasProcesses('s1'), true);

  await h.monitor.killSession('s1');
  assert.deepEqual(
    h.killed.map(([pid]) => pid),
    [800, 700],
  );
});

// The adopt window: the retiring provider is still tracked while its children
// already are, so every descendant is reachable from two roots.
const compactionRows: ProcessRecord[] = [
  { pid: 600, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec' },
  { pid: 800, ppid: 600, startedAt: 0, command: 'node /w/node_modules/.bin/vite' },
  { pid: 900, ppid: 600, startedAt: 0, command: 'node /w/node_modules/.bin/tsc --watch' },
];

test("pruning a session's last adopted root publishes an empty list", async () => {
  const h = harness(compactionRows, new Map(), {
    emit: (id, processes) => {
      // The state is committed before the emit fires.
      if (processes.length === 0) assert.equal(h.monitor.hasProcesses(id), false);
      h.emitted.push([id, processes]);
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.adoptDescendantsAsRoots('s1', 600);
  h.monitor.untrack(600, 's1');
  await h.monitor.scan();
  assert.equal(h.monitor.hasProcesses('s1'), true);

  // Both adopted roots exit; nothing is left to attribute to the session.
  h.setRows([]);
  await h.monitor.scan();
  assert.equal(h.monitor.hasProcesses('s1'), false);
  assert.deepEqual(h.monitor.processesFor('s1'), []);
  assert.deepEqual(h.emitted.at(-1), ['s1', []]);
});

test('an adopted root is published once, and dropped rather than re-attached when its pid is recycled', async () => {
  const h = harness(compactionRows);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.adoptDescendantsAsRoots('s1', 600);
  // Reachable from the retiring provider and as its own root, each pid shows once.
  await h.monitor.scan();
  assert.deepEqual(
    h.monitor.processesFor('s1').map((entry) => entry.pid),
    [800, 900],
  );
  h.monitor.untrack(600, 's1');
  await h.monitor.scan();
  assert.deepEqual(
    h.monitor.processesFor('s1').map((entry) => entry.pid),
    [800, 900],
  );

  // pid 800 exited and the OS handed the number to a stranger.
  h.setRows([
    { pid: 800, ppid: 1, startedAt: 50_000, command: '/usr/bin/someone-elses-daemon' },
    { pid: 900, ppid: 1, startedAt: 0, command: 'node /w/node_modules/.bin/tsc --watch' },
  ]);
  await h.monitor.scan();

  assert.deepEqual(
    h.monitor.processesFor('s1').map((entry) => entry.pid),
    [900],
  );
});

test('the SIGKILL sweep skips a pid that was recycled during the grace window', async () => {
  let table: ProcessRecord[] = [...rows];
  const h = harness(rows, new Map(), {
    listProcesses: async () => table,
    scheduleKillPoll: (cb) => {
      // The grace window: 800 died and its pid now belongs to someone else.
      table = [
        rows[0],
        rows[1],
        { pid: 800, ppid: 1, startedAt: 90_000, command: '/usr/bin/someone-elses-daemon' },
      ];
      setImmediate(cb);
      return { cancel() {} };
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();

  await h.monitor.killSession('s1');
  assert.deepEqual(h.killed, [
    [800, 'SIGTERM'],
    [700, 'SIGTERM'],
    [700, 'SIGKILL'],
  ]);
});

test('adoptDescendantsAsRoots reports failure when the process table is unreadable', async () => {
  const h = harness(rows, new Map(), {
    listProcesses: () => Promise.reject(new Error('ps: cannot fork')),
  });
  h.monitor.track('s1', 600, () => true);
  assert.equal(await h.monitor.adoptDescendantsAsRoots('s1', 600), false);
});

// `droid` spawns the stdio MCP servers from `.factory/mcp.json` as its own
// children, so the walk finds them under the session's root.
const mcpRows: ProcessRecord[] = [
  { pid: 600, ppid: 1, startedAt: 0, command: '/usr/local/bin/droid exec' },
  { pid: 700, ppid: 600, startedAt: 0, command: 'npx -y some-mcp --stdio' },
  { pid: 710, ppid: 700, startedAt: 0, command: 'node /w/some-mcp/dist/server.js' },
  { pid: 800, ppid: 600, startedAt: 0, command: 'node /w/node_modules/.bin/vite' },
  { pid: 810, ppid: 600, startedAt: 0, command: 'npx -y some-mcp-two' },
];

test('an ignored command hides its whole subtree and nothing else', async () => {
  const h = harness(mcpRows);
  h.monitor.setIgnoredCommands('s1', (command) => commandLineContains(command, 'npx -y some-mcp'));
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();

  assert.deepEqual(
    h.monitor.processesFor('s1').map((entry) => entry.pid),
    [800, 810],
  );
  assert.equal(h.monitor.hasProcesses('s1'), true);

  // Only ignored plumbing left: nothing may hold the session open.
  h.setRows(mcpRows.filter((row) => row.pid !== 800 && row.pid !== 810));
  await h.monitor.scan();
  assert.deepEqual(h.monitor.processesFor('s1'), []);
  assert.equal(h.monitor.hasProcesses('s1'), false);
});

test('a recycled provider root cannot attach or kill a stranger’s descendants', async () => {
  const h = harness(rows);
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  h.setRows([
    { pid: 600, ppid: 1, startedAt: 50_000, command: 'unrelated-service' },
    { pid: 801, ppid: 600, startedAt: 50_000, command: 'unrelated-worker' },
  ]);
  await h.monitor.scan();
  assert.deepEqual(h.monitor.processesFor('s1'), []);
  await h.monitor.killSession('s1');
  assert.deepEqual(h.killed, []);
});

test('an adoption pending across session close cannot restore its roots', async () => {
  let resolveAdoption: (table: ProcessRecord[]) => void = () => {};
  let holdAdoption = false;
  const h = harness(rows, new Map(), {
    listProcesses: () => {
      if (!holdAdoption) return Promise.resolve(rows);
      holdAdoption = false;
      return new Promise((resolve) => {
        resolveAdoption = resolve;
      });
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  holdAdoption = true;
  const adopting = h.monitor.adoptDescendantsAsRoots('s1', 600);
  await h.monitor.killSession('s1');
  resolveAdoption(rows);
  assert.equal(await adopting, false);
  await h.monitor.scan();
  assert.deepEqual(h.monitor.snapshotPids(), []);
  assert.deepEqual(h.monitor.processesFor('s1'), []);
});

test('journal changes include hidden roots and descendants and retry without UI changes', async () => {
  let writes = 0;
  let fail = false;
  const h = harness([rows[0]], new Map(), {
    onSnapshotChanged: () => {
      writes++;
      if (fail) throw new Error('journal unavailable');
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  assert.equal(writes, 1);
  assert.equal(h.emitted.length, 1);
  fail = true;
  h.setRows([rows[0], rows[1]]);
  await h.monitor.scan();
  assert.equal(writes, 2);
  assert.equal(h.emitted.length, 1);
  fail = false;
  await h.monitor.scan();
  assert.equal(writes, 3);
  assert.deepEqual(
    h.monitor.snapshotPids().map((entry) => entry.pid),
    [600, 700],
  );
  await h.monitor.scan();
  assert.equal(writes, 3);
});

test('the last root’s failed empty publication retries without restoring stale work', async () => {
  let fail = false;
  const delivered: number[] = [];
  const h = harness(rows, new Map(), {
    emit: (_id, processes) => {
      if (fail) throw new Error('bridge unavailable');
      delivered.push(processes.length);
    },
  });
  h.monitor.track('s1', 600, () => true);
  await h.monitor.scan();
  fail = true;
  h.monitor.untrack(600, 's1');
  assert.equal(h.monitor.hasProcesses('s1'), false);
  fail = false;
  await h.tick();
  assert.deepEqual(delivered, [1, 0]);
});

test('closing a session with no tracked processes skips host discovery', async () => {
  const h = harness([], new Map(), {
    listProcesses: async () => assert.fail('there are no provider processes to discover'),
    listListeningPorts: async () => assert.fail('there are no processes to attach ports to'),
  });
  await h.monitor.killSession('empty');
  assert.deepEqual(h.killed, []);
  assert.deepEqual(h.emitted, [['empty', []]]);
});
