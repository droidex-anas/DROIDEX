import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import {
  deferred,
  drain,
  wakeMessage as message,
  wakeProject as project,
  wakeQueue,
  queuedThread,
  input,
  tick,
} from '../testing/projectServiceHarness.js';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type { Project } from './wakeLedger.js';

test('acceptance removes only its claim and holds the turn slot until completion', async (t) => {
  const state = project();
  const admitted = deferred<AutomationDeliveryReceipt>();
  const finished = deferred<void>();
  const calls: string[] = [];
  let saved: Project | undefined;
  const queue = wakeQueue(
    t,
    async (_target, prompt) => {
      calls.push(prompt);
      if (calls.length === 1) return admitted.promise;
      return { status: 'accepted', settled: Promise.resolve() };
    },
    {
      save: async () => {
        saved = structuredClone(state);
      },
    },
  );
  queue.kick(state);
  await tick();
  assert.equal(saved?.delivery?.state, 'sending');
  state.pending.push(message('arrived-during-admission'));
  queue.kick(state);
  admitted.resolve({ status: 'accepted', settled: finished.promise });
  await tick();
  assert.deepEqual(
    state.pending.map((item) => item.id),
    ['arrived-during-admission'],
  );
  queue.available(state, 'main');
  await tick();
  assert.equal(calls.length, 1, 'a live accepted turn still owns its slot');
  finished.resolve();
  await drain();
  assert.equal(calls.length, 2);
  assert.match(calls[1], /arrived-during-admission/);
  assert.doesNotMatch(calls[1], /"first"/);
});

test('availability arriving during an awaited busy receipt is not lost', async (t) => {
  const state = project();
  const receipt = deferred<AutomationDeliveryReceipt>();
  let calls = 0;
  const queue = wakeQueue(t, async () => {
    calls += 1;
    if (calls === 1) return receipt.promise;
    return { status: 'accepted', settled: Promise.resolve() };
  });
  queue.kick(state);
  await tick();
  queue.available(state, 'main');
  receipt.resolve({ status: 'busy', retryOn: 'target' });
  await drain();
  assert.equal(calls, 2);
});

test('capacity waits block only that recipient until availability', async (t) => {
  const state = project();
  const targets: string[] = [];
  const queue = wakeQueue(t, async (target) => {
    targets.push(target);
    return targets.length === 1
      ? { status: 'busy', retryOn: 'capacity' }
      : { status: 'accepted', settled: Promise.resolve() };
  });
  queue.kick(state);
  await drain();
  assert.deepEqual(targets, ['main']);

  state.pending.push(message('worker-message', 'worker'));
  queue.kick(state);
  await drain();
  assert.deepEqual(targets, ['main', 'worker']);

  state.pending.push(message('main-again'));
  queue.available(state, 'main');
  await drain();
  assert.deepEqual(targets, ['main', 'worker', 'main']);
});

test('a report refused before handoff stays unchanged and delivers once after availability', async (t) => {
  const state = project();
  const pending = structuredClone(state.pending);
  let attempts = 0;
  const sent: string[] = [];
  const queue = wakeQueue(
    t,
    async (_target, prompt) => {
      attempts += 1;
      if (attempts === 1) return { status: 'busy', retryOn: 'target' };
      sent.push(prompt);
      return { status: 'accepted', settled: Promise.resolve() };
    },
    { sessions: { get: () => sessionSummary({ streaming: true }) } },
  );
  queue.kick(state);
  await drain();
  assert.deepEqual(state.pending, pending);
  assert.equal(state.delivery, undefined);
  queue.kick(state);
  await drain();
  assert.equal(attempts, 1);
  queue.available(state, 'main');
  await drain();
  assert.equal(state.pending.length, 0);
  assert.equal(state.delivery, undefined);
  queue.available(state, 'main');
  await drain();
  assert.equal(attempts, 2);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Worker reported back \(thread worker\):\nfirst/);
});

test('completed callbacks free the global limit of two accepted worker turns', async (t) => {
  const states = [project('first'), project('second'), project('third')];
  states.forEach((item) => {
    item.pending[0].to = item.id;
  });
  states[0].pending.push(message('first-backlog', 'first-next'));
  const firstFinished = deferred<void>();
  const finished = deferred<void>();
  t.after(() => {
    firstFinished.resolve();
    finished.resolve();
  });
  const order: string[] = [];
  const queue = wakeQueue(t, async (target) => {
    order.push(target);
    return {
      status: 'accepted',
      settled: target === 'first' ? firstFinished.promise : finished.promise,
    };
  });
  queue.start(states);
  await drain();
  assert.equal(order.length, 2);
  assert.deepEqual(order, ['first', 'second']);
  firstFinished.resolve();
  await drain();
  assert.equal(order.length, 3);
  assert.deepEqual(order, ['first', 'second', 'third']);
});

test('explicit resume rechecks both target and capacity busy markers', async (t) => {
  for (const retryOn of ['target', 'capacity'] as const) {
    const state = project();
    let calls = 0;
    const queue = wakeQueue(t, async () => {
      calls += 1;
      if (calls === 1) return { status: 'busy', retryOn };
      return { status: 'accepted', settled: Promise.resolve() };
    });
    queue.kick(state);
    await tick();
    await tick();
    assert.equal(calls, 1);
    state.paused = true;
    queue.invalidate(state);
    state.paused = false;
    queue.invalidate(state);
    queue.kick(state);
    await tick();
    await tick();
    assert.equal(calls, 2, retryOn + ' must be rechecked on explicit resume');
    assert.equal(state.pending.length, 0);
  }
});

test('a cancelled admission cannot restore a busy marker after resume', async (t) => {
  const state = project();
  const admitted = deferred<AutomationDeliveryReceipt>();
  let calls = 0;
  const queue = wakeQueue(t, async () => {
    calls += 1;
    if (calls === 1) return admitted.promise;
    return { status: 'accepted', settled: Promise.resolve() };
  });
  queue.kick(state);
  await tick();
  state.paused = true;
  queue.invalidate(state);
  admitted.resolve({ status: 'busy', retryOn: 'target' });
  await tick();
  state.paused = false;
  queue.invalidate(state);
  queue.kick(state);
  await drain();
  assert.equal(calls, 2);
  assert.equal(state.pending.length, 0);
});

test('reports steer through a full delivery gate and settle at handoff', async (t) => {
  const first = project('first');
  const second = project('second');
  second.pending[0].to = 'other';
  const report = project('report');
  report.threads[0].appSessionId = 'running';
  report.threads[1].ownerAppSessionId = 'running';
  report.pending[0].to = 'running';
  const finished = deferred<void>();
  const wakes: string[] = [];
  const steers: string[] = [];
  let running = true;
  const queue = wakeQueue(
    t,
    async (target) => {
      wakes.push(target);
      return { status: 'accepted', settled: finished.promise };
    },
    {
      sessions: {
        get: (id) =>
          id === 'running' ? sessionSummary({ appSessionId: id, streaming: running }) : undefined,
        steer: async (_target, prompt, _current, _now, delivery) => {
          delivery?.accepted();
          steers.push(prompt);
          return true;
        },
      },
    },
  );
  queue.start([first, second, report]);
  await drain();
  assert.equal(wakes.length, 2);
  assert.equal(steers.length, 1);
  assert.equal(report.delivery, undefined);
  assert.match(steers[0], /Worker reported back \(thread worker\)/);
  assert.equal(report.pending.length, 0);
  running = false;
  queue.available(report, 'running');
  finished.resolve();
  await tick();
  assert.equal(wakes.length, 2, 'a handed-off steer cannot wake the owner again');
});

test('existing resume admissions precede queued starts, which launch in FIFO order', async (t) => {
  const state = project();
  state.pending[0].to = 'stopped';

  for (const [index, id] of ['new-first', 'new-second'].entries())
    state.threads.push(queuedThread(id, index + 1));
  const admitted = deferred<AutomationDeliveryReceipt>();
  const finished = deferred<void>();
  const starts: string[] = [];
  const queue = wakeQueue(t, async () => admitted.promise, {
    sessions: { isLive: (id) => id !== 'stopped' },
    launch: async (_project, thread) => {
      starts.push(thread.appSessionId);
      delete thread.queuedSpawn;
      return true;
    },
  });
  queue.kick(state);
  await tick();
  assert.deepEqual(queue.waitReason('new-first'), { kind: 'start', position: 1 });
  assert.deepEqual(queue.waitReason('new-second'), { kind: 'start', position: 2 });
  assert.deepEqual(starts, []);
  admitted.resolve({ status: 'accepted', settled: finished.promise });
  await drain();
  await tick();
  assert.deepEqual(starts, ['new-first', 'new-second']);
  assert.equal(queue.waitReason('new-first'), undefined);
  finished.resolve();
});

test('a resume behind its own report claim does not block another project from starting', async (t) => {
  const reports = project('reports');
  reports.threads[1].appSessionId = 'dormant';
  reports.pending[0].from = 'dormant';
  const admission = deferred<void>();
  const starts: string[] = [];
  const queue = wakeQueue(t, async () => ({ status: 'busy', retryOn: 'target' }), {
    sessions: {
      get: (id) => (id === 'main' ? sessionSummary({ streaming: true }) : undefined),
      isLive: (id) => id !== 'dormant',
      steer: async (_target, _prompt, _current, _now, delivery) => {
        await admission.promise;
        delivery?.accepted();
        return true;
      },
    },
    launch: async (_project, thread) => {
      starts.push(thread.appSessionId);
      delete thread.queuedSpawn;
      return true;
    },
  });
  queue.kick(reports);
  await drain();
  assert.ok(reports.delivery);
  reports.pending.push({ id: 'resume', from: 'main', to: 'dormant', kind: 'message', text: 'Go' });
  const waiting = project('waiting');
  waiting.pending = [];
  waiting.threads[1].queuedSpawn = { phase: 'queued', input, order: 1 };
  queue.capacityChanged([reports, waiting]);
  await drain();
  const startedBeforeAdmission = [...starts];
  admission.resolve();
  await drain();
  assert.deepEqual(startedBeforeAdmission, ['worker']);
});

test('a queued spawn waits for its own project resumes hidden by a report claim', async (t) => {
  const state = project();
  const admission = deferred<void>();
  const order: string[] = [];
  const queue = wakeQueue(
    t,
    async (target) => {
      order.push(target);
      return { status: 'accepted', settled: Promise.resolve() };
    },
    {
      sessions: {
        get: (id) => (id === 'main' ? sessionSummary({ streaming: true }) : undefined),
        isLive: (id) => id === 'main',
        steer: async (_target, _prompt, _current, _now, delivery) => {
          await admission.promise;
          delivery?.accepted();
          return true;
        },
      },
      launch: async (_project, thread) => {
        order.push(thread.appSessionId);
        delete thread.queuedSpawn;
        return true;
      },
    },
  );
  queue.kick(state);
  await drain();
  assert.ok(state.delivery);
  state.threads.push(queuedThread('queued', 1));
  state.pending.push({ id: 'resume', from: 'main', to: 'worker', kind: 'message', text: 'Go' });
  queue.capacityChanged([state]);
  await drain();
  const beforeAdmission = [...order];
  admission.resolve();
  await drain();
  assert.deepEqual(beforeAdmission, []);
  assert.deepEqual(order, ['worker', 'queued']);
});

test('a busy streaming recipient retries only after availability changes', async (t) => {
  const state = project();
  const pending = structuredClone(state.pending);
  let attempts = 0;
  let saves = 0;
  const queue = wakeQueue(
    t,
    async () => {
      attempts += 1;
      return { status: 'busy', retryOn: 'target' };
    },
    {
      sessions: { get: () => sessionSummary({ streaming: true }) },
      save: async () => {
        saves += 1;
      },
    },
  );
  queue.kick(state);
  await drain();
  assert.equal(attempts, 1);
  assert.deepEqual(state.pending, pending);
  assert.equal(state.delivery, undefined);
  const parkedSaves = saves;
  queue.kick(state);
  await drain();
  assert.equal(attempts, 1);
  assert.equal(saves, parkedSaves);
  queue.available(state, 'main');
  await drain();
  assert.equal(attempts, 2);
});

test('worker resumes precede queued starts while reports wait for a released stopped lead', async (t) => {
  const states = [project('first'), project('second'), project('resume'), project('spawn')];
  states[0].pending[0].to = 'worker';
  states[1].pending[0].to = 'other-live';
  states[2].pending[0].to = 'sleeping';
  states[3].leadStopped = true;
  states[3].threads[1].queuedSpawn = { phase: 'queued', input, order: 1 };
  const finished = deferred<void>();
  const order: string[] = [];
  const queue = wakeQueue(
    t,
    async (target) => {
      order.push(target);
      return {
        status: 'accepted',
        settled: target === 'sleeping' ? Promise.resolve() : finished.promise,
      };
    },
    {
      sessions: { isLive: (id) => id !== 'sleeping' && id !== 'main' },
      launch: async (_project, thread) => {
        order.push('spawn');
        delete thread.queuedSpawn;
        return true;
      },
    },
  );
  queue.start(states);
  await drain();
  const beforeSettlement = [...order];
  finished.resolve();
  await drain();
  assert.deepEqual(beforeSettlement, ['worker', 'other-live']);
  assert.deepEqual(order, ['worker', 'other-live', 'sleeping', 'spawn']);
});

test('a sleeping lead wakes through two occupied worker slots before a new worker starts', async (t) => {
  const state = project();
  state.threads.push({ ...state.threads[1], appSessionId: 'second', title: 'Second' });
  state.pending = ['worker', 'second'].map((to) => ({
    id: to,
    from: 'main',
    to,
    kind: 'message',
    text: 'Work',
  }));
  const workersFinished = deferred<void>();
  const leadAdmitted = deferred<AutomationDeliveryReceipt>();
  const order: string[] = [];
  const queue = wakeQueue(
    t,
    async (target) => {
      order.push(target);
      return target === 'main'
        ? leadAdmitted.promise
        : { status: 'accepted', settled: workersFinished.promise };
    },
    {
      launch: async (_project, thread) => {
        order.push('spawn');
        delete thread.queuedSpawn;
        return true;
      },
    },
  );
  queue.kick(state);
  await drain();
  assert.deepEqual(order, ['worker', 'second']);
  state.pending.push(message('lead-wake'));
  state.threads.push(queuedThread('new', 1));
  queue.kick(state);
  await drain();
  assert.deepEqual(order, ['worker', 'second', 'main']);
  leadAdmitted.resolve({ status: 'accepted', settled: Promise.resolve() });
  await drain();
  assert.deepEqual(order, ['worker', 'second', 'main', 'spawn']);
  workersFinished.resolve();
});

test('the delivery loop guard allows a large team to report before holding a repeated loop', async (t) => {
  const state = project();
  for (let i = 2; i < 120; i += 1)
    state.threads.push({ ...state.threads[1], appSessionId: `worker-${i}` });
  let delivered = 0;
  let error = '';
  const queue = wakeQueue(
    t,
    async () => {
      delivered += 1;
      return { status: 'accepted', settled: Promise.resolve() };
    },
    {
      fail: (reason) => {
        error = String(reason);
        state.paused = true;
      },
    },
  );
  for (let i = 0; i < 361; i += 1) {
    if (i) state.pending.push(message(`report-${i}`));
    queue.kick(state);
    await drain();
  }
  assert.equal(delivered, 360);
  assert.match(error, /delivery loop exceeded 360 deliveries in 5 minutes for 120 threads/);
});
