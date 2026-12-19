import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { deferred } from '../testing/deferred.js';
import { ProjectService, WAKE_CAP } from './ProjectService.js';
import { ProjectWakeQueue } from './ProjectWakeQueue.js';
import { ProjectStore } from './projectStore.js';
import type { PullRequestReading } from './pullRequests.js';
import type { ProjectTask } from './types.js';

const realSetTimeout = globalThis.setTimeout;
const COALESCE_MS = 500;
const POLL_MS = 3 * 60_000;
const HOUR = 60 * 60_000;
const PR = 'https://github.com/o/r/pull/1';

const reading = (
  checks: 'pending' | 'passed' | 'failed',
  review = '',
  state: 'OPEN' | 'MERGED' | 'CLOSED' = 'OPEN',
): PullRequestReading => ({
  status: 'ok',
  state,
  checks,
  review,
  number: 1,
  url: PR,
  isDraft: false,
  mergeable: 'UNKNOWN',
  counts: { passed: 0, failed: 0, pending: 0, failing: [], [checks]: 1 },
});

/**
 * A ProjectService on a temporary profile under mocked time, a queue over it,
 * and a lead and `gh` the test controls. `restart` is an app restart.
 */
async function wakeQueue(
  t: TestContext,
  tasks: ProjectTask[] = [],
  autoFixWatching: (url: string) => boolean = () => false,
) {
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: Date.UTC(2026, 11, 12, 9),
  });
  const root = await mkdtemp(join(tmpdir(), 'droidex-queue-'));
  const prompts: string[] = [];
  const problems: string[] = [];
  const lead: {
    ready: (isCurrent: () => boolean) => Promise<boolean>;
    receipt: () => Promise<AutomationDeliveryReceipt>;
  } = {
    ready: () => Promise.resolve(true),
    receipt: () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() }),
  };
  const gh = { calls: 0, next: reading('pending') };
  let service: ProjectService;
  let queue: ProjectWakeQueue;
  const open = async () => {
    service = await ProjectService.open(join(root, 'projects'), () => undefined);
    queue = new ProjectWakeQueue(
      service,
      {
        deliver: async (_id, prompt, isCurrent) => {
          if (!(await lead.ready(isCurrent))) return { status: 'cancelled' };
          prompts.push(prompt);
          return lead.receipt();
        },
        resume: () => undefined,
      },
      {
        view: () => {
          gh.calls += 1;
          return Promise.resolve(gh.next);
        },
      },
      (_id, problem) => problems.push(problem),
      autoFixWatching,
    );
    queue.start();
  };
  await open();
  const { id } = await service!.create({
    name: 'Release',
    goal: 'Ship the release notes',
    cwd: root,
    lead: { provider: 'droid' },
  });
  if (tasks.length) {
    const store = new ProjectStore(join(root, 'projects', 'records.json'));
    const [record] = await store.load();
    await store.save([{ ...record, tasks }]);
    queue!.close();
    await open();
  }
  t.after(async () => {
    queue.close();
    t.mock.timers.reset();
    // A save the queue began just before close() may still be landing.
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  /** Waits, in real time, for the asynchronous work behind the mocked clock to settle on `done`. */
  async function until(done: () => boolean) {
    for (let waited = 0; waited < 2000; waited += 1) {
      await new Promise((resolve) => realSetTimeout(resolve, 2));
      if (done()) return;
    }
    assert.fail('timed out');
  }
  return {
    id,
    prompts,
    problems,
    lead,
    gh,
    get service() {
      return service;
    },
    get queue() {
      return queue;
    },
    until,
    advance: (ms: number) => t.mock.timers.tick(ms),
    async restart() {
      queue.close();
      await open();
    },
    report: (text: string) => service.queueWake(id, { kind: 'report', text }),
  };
}

test('wakes that arrive together reach the lead in one turn that says whose words are whose', async (t) => {
  const p = await wakeQueue(t);
  await p.report('T1 done');
  await p.service.queueWake(p.id, { kind: 'message', text: 'ship it on Friday' });
  await p.report('T2 done');
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.goalWakes === 1);

  assert.equal(p.prompts.length, 1);
  const [prompt] = p.prompts;
  assert.ok(prompt?.startsWith('From DROIDEX, not the user: your Project woke you.'));
  assert.match(prompt, /The user sent a message \(wake [^)]+\):\nship it on Friday/);
  assert.match(prompt, /A worker reported \(wake [^)]+\):\nT1 done/);
  assert.match(prompt, /A worker reported \(wake [^)]+\):\nT2 done/);
  assert.deepEqual(p.service.find(p.id)?.inbox, []);
});

test('nothing is delivered into a running lead turn; what arrived meanwhile goes in the next one', async (t) => {
  const p = await wakeQueue(t);
  const turn = deferred();
  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: turn.promise });
  await p.report('first');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);

  await p.report('second');
  await p.report('third');
  p.advance(10 * COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 2);
  assert.equal(p.prompts.length, 1);

  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  turn.resolve();
  await p.until(() => p.service.find(p.id)?.goalWakes === 1);
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.match(p.prompts[1] ?? '', /second[\s\S]*third/);
});

test("a new lead takes the next wake without waiting for the replaced lead's turn", async (t) => {
  const p = await wakeQueue(t);
  await p.service.bindLead(p.id, 'lead-a', { provider: 'droid' });
  const oldTurn = deferred();
  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: oldTurn.promise });
  await p.report('first');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);

  await p.service.setLead(p.id, { provider: 'droid', modelId: 'other-model' });
  const newTurn = deferred();
  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: newTurn.promise });
  await p.report('second');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.match(p.prompts[1] ?? '', /second/);

  // The old turn ending does not free the new lead mid-turn.
  oldTurn.resolve();
  await p.report('third');
  p.advance(10 * COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 1);
  assert.equal(p.prompts.length, 2);
});
test("a replaced lead's late receipt does not hold its replacement's wakes", async (t) => {
  const p = await wakeQueue(t);
  await p.service.bindLead(p.id, 'lead-a', { provider: 'droid' });
  const receipt = deferred<AutomationDeliveryReceipt>();
  p.lead.receipt = () => receipt.promise;
  await p.report('first');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);

  await p.service.setLead(p.id, { provider: 'droid', modelId: 'other-model' });
  receipt.resolve({ status: 'accepted', settled: new Promise<void>(() => undefined) });
  // Only the wake the new lead takes over with is left.
  await p.until(() => p.service.find(p.id)?.inbox.length === 1);
  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  await p.report('second');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.match(p.prompts[1] ?? '', /lead now[\s\S]*second/);
});

test('a busy lead keeps its wakes until it is kicked, and a refused delivery does not count', async (t) => {
  const p = await wakeQueue(t);
  p.lead.receipt = () => Promise.resolve({ status: 'busy', retryOn: 'target' });
  await p.report('T1 done');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);
  await p.report('T2 done');
  p.advance(10 * COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 2);
  assert.equal(p.prompts.length, 1);
  assert.equal(p.service.find(p.id)?.goalWakes, 0);

  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  p.queue.kick(p.id);
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.goalWakes === 1);
  assert.match(p.prompts[1] ?? '', /T1 done[\s\S]*T2 done/);
});

test('a native request answered after claim is not dispatched or counted', async (t) => {
  const p = await wakeQueue(t, [
    {
      id: 'T1',
      title: 'Prepare the release',
      state: 'working',
      workers: [
        { id: 'W1', label: 'builder', harness: 'codex', state: 'working', appSessionId: 'worker' },
      ],
    },
  ]);
  const claim = p.service.claimLeadWake.bind(p.service);
  t.mock.method(p.service, 'claimLeadWake', async (id: string) => {
    const wakes = await claim(id);
    await p.service.clearWorkerPromptWake('worker', 'question');
    return wakes;
  });
  await p.service.notifyWorkerPrompt(p.id, 'T1', 'worker', {
    requestId: 'question',
    text: 'Which format?',
    at: Date.now(),
  });
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 0);
  assert.deepEqual(p.prompts, []);
  assert.equal(p.service.find(p.id)?.goalWakes, 0);

  await p.report('Unrelated report');
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.goalWakes === 1);
  assert.equal(p.prompts.length, 1);
  assert.match(p.prompts[0], /Unrelated report/);
});

test('a native request retired during dispatch preparation is dropped and the remaining report is retried', async (t) => {
  const p = await wakeQueue(t, [
    {
      id: 'T1',
      title: 'Prepare the release',
      state: 'working',
      workers: [
        { id: 'W1', label: 'builder', harness: 'codex', state: 'working', appSessionId: 'worker' },
      ],
    },
  ]);
  const entered = deferred();
  const proceed = deferred();
  p.lead.ready = async (isCurrent) => {
    entered.resolve();
    await proceed.promise;
    return isCurrent();
  };
  await p.service.notifyWorkerPrompt(p.id, 'T1', 'worker', {
    requestId: 'question',
    text: 'Which format?',
    at: Date.now(),
  });
  await p.report('Keep this report');
  p.advance(COALESCE_MS);
  await entered.promise;
  try {
    await p.service.clearWorkerPromptWake('worker', 'question');
    assert.equal(p.service.find(p.id)?.goalWakes, 0);
  } finally {
    proceed.resolve();
  }
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 0);
  assert.equal(p.service.find(p.id)?.goalWakes, 1);
  assert.equal(p.prompts.length, 1);
  assert.match(p.prompts[0], /Keep this report/);
  assert.doesNotMatch(p.prompts[0], /Which format/);
});

test('a lead that cannot be reached is reported once and not retried until kicked', async (t) => {
  const p = await wakeQueue(t);
  p.lead.receipt = () => {
    // As a launch that fails frees its room, which kicks every queue.
    p.queue.kick(p.id);
    return Promise.resolve({ status: 'unavailable', error: 'The lead chat is gone.' });
  };
  await p.report('T1 done');
  p.advance(COALESCE_MS);
  await p.until(() => p.problems.length === 1);
  await p.report('T2 done');
  p.advance(10 * COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 2);
  assert.deepEqual(p.problems, ['The lead chat is gone.']);
  assert.equal(p.prompts.length, 1);
});

test('a wake the lead may have taken without saying so is reported and never sent again', async (t) => {
  const p = await wakeQueue(t);
  p.lead.receipt = () =>
    Promise.resolve({ status: 'unknown', error: 'Delivery was not acknowledged.' });
  await p.service.queueWake(p.id, { kind: 'message', text: 'ship it on Friday' });
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 0);
  assert.deepEqual(p.problems, ['Delivery was not acknowledged.']);

  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  p.queue.kick(p.id);
  p.advance(10 * COALESCE_MS);
  await p.report('T1 done');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.doesNotMatch(p.prompts[1] ?? '', /ship it on Friday/);
});
test('a wake the lead may have taken is not sent again when its removal fails to save', async (t) => {
  const p = await wakeQueue(t);
  p.lead.receipt = () => {
    const failing = t.mock.method(ProjectStore.prototype, 'save', () => {
      failing.mock.restore();
      return Promise.reject(new Error('Disk full'));
    });
    return Promise.resolve({ status: 'unknown', error: 'Delivery was not acknowledged.' });
  };
  await p.service.queueWake(p.id, { kind: 'message', text: 'ship it on Friday' });
  p.advance(COALESCE_MS);
  await p.until(() => p.problems.length === 2);
  assert.deepEqual(p.problems, ['Delivery was not acknowledged.', 'Disk full']);

  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  p.queue.kick(p.id);
  await p.report('T1 done');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.doesNotMatch(p.prompts[1] ?? '', /ship it on Friday/);
  await p.until(() => p.service.find(p.id)?.inbox.length === 0);
});

test('at the cap the lead is held, one item asks the user, and Continue sends what was held', async (t) => {
  const p = await wakeQueue(t);
  for (let wake = 0; wake < WAKE_CAP; wake += 1) {
    await p.report(`report ${String(wake)}`);
    p.advance(COALESCE_MS);
    await p.until(() => p.service.find(p.id)?.goalWakes === wake + 1);
  }
  await p.report('held one');
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.waiting.length === 1);
  await p.report('held two');
  p.advance(10 * COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 2);
  assert.equal(p.prompts.length, WAKE_CAP);
  assert.deepEqual(
    p.service.find(p.id)?.waiting.map((item) => item.kind),
    ['wake-cap'],
  );

  await p.service.continueGoal(p.id);
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === WAKE_CAP + 1);
  assert.match(p.prompts.at(-1) ?? '', /held one[\s\S]*held two/);
  assert.match(p.prompts.at(-1) ?? '', /wake 1 of 10/);
});

test('a time wake fires at its time, once, and a restart catches up on one that came due while closed', async (t) => {
  const p = await wakeQueue(t);
  const at = Date.now() + HOUR;
  await p.service.setWake(p.id, { id: 'w1', kind: 'time', at, note: 'check CI' });
  p.advance(HOUR - 1);
  await new Promise((resolve) => realSetTimeout(resolve, 20));
  assert.equal(p.prompts.length, 0);
  p.advance(1);
  await p.until(() => p.service.find(p.id)?.wakes.length === 0);
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);
  assert.match(p.prompts[0] ?? '', /A wake you set went off \(wake [^)]+\):\ncheck CI/);

  await p.service.setWake(p.id, { id: 'w2', kind: 'time', at: Date.now() + HOUR, note: 'again' });
  p.queue.close();
  p.advance(2 * HOUR);
  await p.restart();
  p.advance(0);
  await p.until(() => p.service.find(p.id)?.inbox.length === 1);
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.match(p.prompts[1] ?? '', /again/);
});

test('wakes left in the inbox by a restart are delivered when the queue starts', async (t) => {
  const p = await wakeQueue(t);
  const turn = deferred();
  p.lead.receipt = () => Promise.resolve({ status: 'busy', retryOn: 'target' });
  await p.report('before the restart');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);
  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: turn.promise });
  await p.restart();
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 2);
  assert.match(p.prompts[1] ?? '', /before the restart/);
});

test('a pull request wake records its state first, then fires once when the checks pass, and the poll stops', async (t) => {
  const p = await wakeQueue(t);
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'step 2' });
  await p.until(() => pollRecorded(p));
  assert.equal(p.service.find(p.id)?.inbox.length, 0);

  p.advance(POLL_MS);
  await new Promise((resolve) => realSetTimeout(resolve, 20));
  assert.equal(p.service.find(p.id)?.inbox.length, 0);

  p.gh.next = reading('passed');
  p.advance(POLL_MS);
  await p.until(() => p.service.find(p.id)?.wakes.length === 0);
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);
  assert.match(
    p.prompts[0] ?? '',
    new RegExp(`A pull request you watch changed[^]*${PR}: checks passed\\. \\(step 2\\)`),
  );

  const calls = p.gh.calls;
  p.advance(10 * POLL_MS);
  await new Promise((resolve) => realSetTimeout(resolve, 20));
  assert.equal(p.gh.calls, calls);
});

/** Whether the first poll of the one pull request wake has recorded what it saw. */
function pollRecorded(p: Awaited<ReturnType<typeof wakeQueue>>): boolean {
  const wake = p.service.find(p.id)?.wakes[0];
  return wake?.kind === 'pull-request' && wake.seen !== undefined;
}

test('Auto-fix owns failed check wakes while the lead still hears when checks pass and review changes', async (t) => {
  const p = await wakeQueue(t, [], (url) => url === PR);
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'n' });
  await p.until(() => pollRecorded(p));

  p.gh.next = reading('failed');
  p.advance(POLL_MS);
  await p.until(() => {
    const wake = p.service.find(p.id)?.wakes[0];
    return wake?.kind === 'pull-request' && wake.seen?.checks === 'failed';
  });
  assert.equal(p.service.find(p.id)?.inbox.length, 0);
  assert.equal(p.prompts.length, 0);

  p.gh.next = reading('passed', 'APPROVED');
  p.advance(POLL_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 1);
  assert.match(
    p.service.find(p.id)?.inbox[0]?.text ?? '',
    /checks passed; review decision is now APPROVED/,
  );
});

for (const [name, after, said] of [
  ['failing checks', reading('failed'), /checks failed/],
  [
    'a review decision change',
    reading('pending', 'CHANGES_REQUESTED'),
    /review decision is now CHANGES_REQUESTED/,
  ],
  ['a merge', reading('pending', '', 'MERGED'), /merged/],
] as const)
  test(`a pull request wake fires at once on ${name}`, async (t) => {
    const p = await wakeQueue(t);
    await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'n' });
    await p.until(() => pollRecorded(p));
    p.gh.next = after;
    p.advance(POLL_MS);
    await p.until(() => p.service.find(p.id)?.inbox.length === 1);
    assert.match(p.service.find(p.id)?.inbox[0]?.text ?? '', said);
    assert.deepEqual(p.service.find(p.id)?.wakes, []);
  });

test('what a poll saw survives a restart, so a change while the app was closed still wakes the lead', async (t) => {
  const p = await wakeQueue(t);
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'n' });
  await p.until(() => pollRecorded(p));
  p.queue.close();
  p.gh.next = reading('passed');
  await p.restart();
  await p.until(() => p.service.find(p.id)?.wakes.length === 0);
  assert.match(p.service.find(p.id)?.inbox[0]?.text ?? '', /checks passed/);
});

test('a pull request that cannot be read is reported once, not every three minutes', async (t) => {
  const p = await wakeQueue(t);
  p.gh.next = { status: 'signed-out' };
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'n' });
  await p.until(() => p.problems.length === 1);
  for (let poll = 0; poll < 3; poll += 1) {
    p.advance(POLL_MS);
    await p.until(() => p.gh.calls === poll + 2);
  }
  assert.equal(p.problems.length, 1);
  assert.match(p.problems[0] ?? '', /not signed in/);
});

test('archiving a Project stops its timers and its poll', async (t) => {
  const p = await wakeQueue(t);
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'n' });
  await p.until(() => p.gh.calls === 1);
  await p.service.archive(p.id, true);
  const calls = p.gh.calls;
  p.advance(5 * POLL_MS);
  await new Promise((resolve) => realSetTimeout(resolve, 20));
  assert.equal(p.gh.calls, calls);
});

test('a kick that lands while a delivery awaits its busy receipt is not lost', async (t) => {
  const p = await wakeQueue(t);
  const receipt = deferred<AutomationDeliveryReceipt>();
  p.lead.receipt = () => receipt.promise;
  await p.report('T1 done');
  p.advance(COALESCE_MS);
  await p.until(() => p.prompts.length === 1);

  p.queue.kick(p.id);
  p.lead.receipt = () => Promise.resolve({ status: 'accepted', settled: Promise.resolve() });
  receipt.resolve({ status: 'busy', retryOn: 'target' });
  await p.until(() => p.service.find(p.id)?.inbox.length === 1);
  p.advance(COALESCE_MS);
  await p.until(() => p.service.find(p.id)?.goalWakes === 1);
  assert.equal(p.prompts.length, 2);
});

test('a due wake that cannot be saved is tried again after a wait, not in a loop', async (t) => {
  const p = await wakeQueue(t);
  t.mock.method(p.service, 'fireDueWakes', () => Promise.reject(new Error('disk full')), {
    times: 1,
  });
  await p.service.setWake(p.id, { id: 'w1', kind: 'time', at: Date.now() + 1000, note: 'look' });
  p.advance(1000);
  await p.until(() => p.problems.length === 1);
  p.advance(10_000);
  await new Promise((resolve) => realSetTimeout(resolve, 20));
  assert.deepEqual(p.problems, ['disk full']);
  assert.equal(p.service.find(p.id)?.wakes.length, 1);

  p.advance(20_000);
  await p.until(() => p.service.find(p.id)?.wakes.length === 0);
  assert.equal(p.service.find(p.id)?.inbox.length, 1);
});

test('a pull request first seen with failing checks wakes the lead when they pass', async (t) => {
  const p = await wakeQueue(t);
  p.gh.next = reading('failed');
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'n' });
  await p.until(() => pollRecorded(p));
  p.gh.next = reading('passed');
  p.advance(POLL_MS);
  await p.until(() => p.service.find(p.id)?.inbox.length === 1);
  assert.match(p.service.find(p.id)?.inbox[0]?.text ?? '', /checks passed/);
});

test('a second pull request is read as soon as it is watched, not at the next poll', async (t) => {
  const p = await wakeQueue(t);
  await p.service.setWake(p.id, { id: 'one', kind: 'pull-request', url: PR, note: 'n' });
  await p.until(() => pollRecorded(p));
  await p.service.setWake(p.id, {
    id: 'two',
    kind: 'pull-request',
    url: PR.replace('1', '2'),
    note: 'n',
  });
  await p.until(
    () =>
      p.service.find(p.id)?.wakes.every((wake) => wake.kind === 'pull-request' && wake.seen) ===
      true,
  );
});

test('Auto-fix targets only the bound lead and consumes Project goal wakes', async (t) => {
  const p = await wakeQueue(t);
  await p.service.bindLead(p.id, 'lead-a', { provider: 'droid' });
  const send = (id: string) => p.queue.autoFix(p.id, id, 'Fix CI', () => true);
  assert.equal((await send('old-lead')).status, 'cancelled');
  for (let i = 0; i < WAKE_CAP; i++) assert.equal((await send('lead-a')).status, 'accepted');
  assert.equal((await send('lead-a')).status, 'busy');
  assert.equal(p.prompts.length, WAKE_CAP);
  const cap = p.service.find(p.id)?.waiting.find((w) => w.kind === 'wake-cap');
  assert.ok(cap);
  let watching = 'lead-a';
  p.service.onGoalStop = async (id) => {
    if (watching === id) watching = '';
  };
  await p.service.answer(p.id, cap.id, 'Stop');
  assert.equal(watching, '');
  assert.equal(p.service.find(p.id)?.waiting.length, 0);
});
