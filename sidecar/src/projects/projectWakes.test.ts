import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { ProjectService, WAKE_CAP } from './ProjectService.js';
import { ProjectStore } from './projectStore.js';

function settings(workerId: string) {
  return {
    workerId,
    label: 'builder',
    harness: 'claude' as const,
    model: 'default',
    worktree: `/repo/${workerId}`,
    branch: workerId,
  };
}

test('boot drops native prompt wakes and keeps ordinary reports and user messages', async (t) => {
  const p = await projects(t);
  await p.service.writeFile(p.id, 'PLAN.md', plan(2));
  const planVersion = (await p.service.readFile(p.id, 'PLAN.md')).version;
  const { settle } = await p.service.admitWorker(p.id, 'T1', {
    appSessionId: 'worker',
    ...settings('W1'),
    planVersion,
    checkCurrent: () => {},
    brief: brief('T1'),
  });
  await settle('accepted');
  await p.service.notifyWorkerPrompt(p.id, 'T1', 'worker', {
    requestId: 'req-from-old-runtime',
    text: 'Approve this?',
    at: p.clock.now,
  });
  await p.service.queueWake(p.id, { kind: 'report', text: 'Keep the report' });
  await p.service.queueWake(p.id, { kind: 'message', text: 'Keep the message' });
  assert.deepEqual(
    p.service.leadRecord(p.id).inbox.map(({ text }) => text),
    ['Approve this?', 'Keep the report', 'Keep the message'],
  );
  const store = new ProjectStore(join(p.root, 'projects', 'records.json'));
  const [record] = await store.load();
  record.inbox.push({
    id: 'req-m05bd5k0-1',
    kind: 'report',
    text: 'Report with a request-shaped ID but no native correlation',
    at: p.clock.now,
  });
  await store.save([record]);
  await p.restart();
  assert.deepEqual(
    (await p.service.claimLeadWake(p.id)).map(({ text }) => text),
    [
      'Keep the report',
      'Keep the message',
      'Report with a request-shaped ID but no native correlation',
    ],
  );
  assert.equal(p.service.leadRecord(p.id).goalWakes, 0);
});

const HOUR = 60 * 60_000;
const PR = 'https://github.com/o/r/pull/1';
const OTHER_PR = 'https://github.com/o/r/pull/2';

function brief(taskId: string) {
  return {
    taskId,
    title: taskId,
    fields: {
      goal: 'Ship',
      'your words': 'Ship',
      task: 'Build',
      'done when': 'Tests pass',
      context: 'none',
      'already decided': 'none',
      'may touch': 'none',
      'needs a yes': 'none',
      'when done': 'Report',
    },
  };
}

function plan(count: number): string {
  const tasks = Array.from({ length: count }, (_, index) => [
    `## T${String(index + 1)}: Task ${String(index + 1)}`,
    'owner: writer',
    'harness: claude',
    `order: ${String(index + 1)}`,
    'done when: it is done',
    'assumptions: none',
  ]);
  return ['# PLAN', 'goal: Ship the release notes', ...tasks.flat(), ''].join('\n');
}

/** A ProjectService in a temporary profile with a clock the test moves, and a restart that reopens it. */
async function projects(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-wakes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const clock = { now: Date.UTC(2026, 11, 12, 9) };
  const open = () =>
    ProjectService.open(
      join(root, 'projects'),
      () => undefined,
      () => clock.now,
    );
  let service = await open();
  const { id } = await service.create({
    name: 'Release',
    goal: 'Ship the release notes',
    cwd: root,
    lead: { provider: 'droid' },
  });
  return {
    id,
    root,
    clock,
    get service() {
      return service;
    },
    async restart() {
      service = await open();
    },
    /** The lead takes whatever it is offered, once. */
    async wakeLead(): Promise<string[]> {
      const wakes = await service.claimLeadWake(id);
      await service.settleLeadWake(
        id,
        wakes.map((wake) => wake.id),
      );
      return wakes.map((wake) => wake.text);
    },
  };
}

async function reachCap(p: Awaited<ReturnType<typeof projects>>): Promise<void> {
  for (let wake = 0; wake < WAKE_CAP; wake += 1) {
    await p.service.queueWake(p.id, { kind: 'report', text: `report ${String(wake)}` });
    await p.wakeLead();
  }
}

test('after ten wakes on a goal the lead is held, and the count survives a restart', async (t) => {
  const p = await projects(t);
  await reachCap(p);
  await p.restart();
  assert.equal(p.service.find(p.id)?.goalWakes, WAKE_CAP);

  await p.service.queueWake(p.id, { kind: 'report', text: 'late report' });
  await p.service.queueWake(p.id, { kind: 'report', text: 'later report' });
  assert.deepEqual(await p.wakeLead(), []);
  const record = p.service.find(p.id);
  assert.equal(record?.inbox.length, 2);
  assert.deepEqual(
    record?.waiting.map((item) => [item.kind, item.options]),
    [['wake-cap', ['Continue', 'Stop']]],
  );
  // A lead restarted at the cap still hears why, with what was held.
  const failed = await p.service.offerFailure(p.id, {
    text: 'The lead stopped.',
    options: ['Keep it paused'],
  });
  await p.service.restartLead(p.id, failed, { provider: 'droid' }, 'The lead was restarted.');
  assert.deepEqual(await p.wakeLead(), ['late report', 'later report', 'The lead was restarted.']);
  assert.deepEqual(await p.wakeLead(), []);
});

test('a message from the user still wakes the lead at the cap, and counts', async (t) => {
  const p = await projects(t);
  await reachCap(p);
  await p.service.queueWake(p.id, { kind: 'report', text: 'held report' });
  await p.service.queueWake(p.id, { kind: 'message', text: 'how is it going?' });
  assert.deepEqual(await p.wakeLead(), ['how is it going?']);
  assert.equal(p.service.find(p.id)?.goalWakes, WAKE_CAP + 1);
  assert.deepEqual(
    p.service.find(p.id)?.inbox.map((wake) => wake.text),
    ['held report'],
  );
});

test('a direct lead turn at the cap holds pending reports but not user messages', async (t) => {
  const { service, id } = await projects(t);
  await service.bindLead(id, 'lead', { provider: 'droid' });
  for (let i = 1; i < WAKE_CAP; i++) await service.recordLeadTurn(id, 'lead');
  await service.queueWake(id, { kind: 'report', text: 'Hold this report' });
  await service.recordLeadTurn(id, 'lead');
  assert.equal(service.leadRecord(id).goalWakes, WAKE_CAP);
  assert.deepEqual(
    service.leadRecord(id).waiting.map((item) => item.kind),
    ['wake-cap'],
  );
  await service.queueWake(id, { kind: 'message', text: 'Progress?' });
  assert.deepEqual(
    (await service.claimLeadWake(id)).map((wake) => wake.text),
    ['Progress?'],
  );
});

test('Continue grants ten more wakes and releases what was held', async (t) => {
  const p = await projects(t);
  await reachCap(p);
  await p.service.queueWake(p.id, { kind: 'report', text: 'held report' });
  await p.wakeLead();
  await p.service.continueGoal(p.id);
  assert.equal(p.service.find(p.id)?.goalWakes, 0);
  assert.deepEqual(p.service.find(p.id)?.waiting, []);
  assert.deepEqual(await p.wakeLead(), ['held report']);
});

test('Stop drops held reports and the stored wakes, keeps messages from the user, and clears the item', async (t) => {
  const p = await projects(t);
  await reachCap(p);
  await p.service.setWake(p.id, { id: 'w1', kind: 'time', at: p.clock.now + HOUR, note: 'look' });
  await p.service.queueWake(p.id, { kind: 'report', text: 'held report' });
  await p.wakeLead();
  await p.service.queueWake(p.id, { kind: 'message', text: 'and one more thing' });
  await p.service.stopGoal(p.id);
  const record = p.service.find(p.id);
  assert.deepEqual(
    record?.inbox.map((wake) => wake.text),
    ['and one more thing'],
  );
  assert.deepEqual([record?.wakes, record?.waiting], [[], []]);
});

test('a lead holds at most five wakes, none more than a day ahead, and one per pull request', async (t) => {
  const p = await projects(t);
  const at = p.clock.now + HOUR;
  await assert.rejects(
    p.service.setWake(p.id, { id: 'far', kind: 'time', at: p.clock.now + 25 * HOUR, note: 'x' }),
    /24 hours/,
  );
  await p.service.setWake(p.id, {
    id: 'pr',
    kind: 'pull-request',
    url: 'https://github.com/o/r/pull/1',
    note: 'first',
  });
  await p.service.notePullRequest(p.id, 'pr', 'https://github.com/o/r/pull/1', {
    checks: 'pending',
    review: '',
  });
  // The same pull request under a new id replaces it and keeps what the poll saw.
  await p.service.setWake(p.id, {
    id: 'pr2',
    kind: 'pull-request',
    url: 'https://github.com/o/r/pull/1',
    note: 'again',
  });
  assert.deepEqual(p.service.find(p.id)?.wakes, [
    {
      id: 'pr2',
      kind: 'pull-request',
      url: 'https://github.com/o/r/pull/1',
      note: 'again',
      seen: { checks: 'pending', review: '' },
    },
  ]);
  for (const n of [1, 2, 3, 4])
    await p.service.setWake(p.id, { id: `t${String(n)}`, kind: 'time', at, note: 'x' });
  await assert.rejects(
    p.service.setWake(p.id, { id: 't5', kind: 'time', at, note: 'x' }),
    /5 wakes/,
  );
  // Setting a wake that exists again is a replacement, not a sixth.
  await p.service.setWake(p.id, { id: 't4', kind: 'time', at: at + 1, note: 'moved' });
  assert.equal(p.service.find(p.id)?.wakes.length, 5);
  // A worker's reset wake is DROIDEX's, so the lead's five do not block it.
  await p.service.setWake(p.id, { kind: 'time', at, note: 'reset', resumes: 'worker' });
  p.clock.now = at + 1;
  assert.deepEqual(await p.service.fireDueWakes(p.id), ['worker']);
});

test('an archived Project keeps no wakes and takes none', async (t) => {
  const p = await projects(t);
  await p.service.setWake(p.id, { id: 'w1', kind: 'time', at: p.clock.now + HOUR, note: 'look' });
  await p.service.queueWake(p.id, { kind: 'report', text: 'a report' });
  await p.service.archive(p.id, true);
  const record = p.service.find(p.id);
  assert.deepEqual([record?.inbox, record?.wakes], [[], []]);
  await assert.rejects(p.service.queueWake(p.id, { kind: 'report', text: 'more' }), /archived/);
});

test('time wakes that came due, even while the app was closed, reach the inbox together and oldest first', async (t) => {
  const p = await projects(t);
  const start = p.clock.now;
  await p.service.setWake(p.id, { id: 'late', kind: 'time', at: start + 2 * HOUR, note: 'second' });
  await p.service.setWake(p.id, { id: 'early', kind: 'time', at: start + HOUR, note: 'first' });
  await p.service.setWake(p.id, {
    id: 'future',
    kind: 'time',
    at: start + 5 * HOUR,
    note: 'not yet',
  });
  await p.restart();
  p.clock.now = start + 3 * HOUR;
  await p.service.fireDueWakes(p.id);
  const record = p.service.find(p.id);
  assert.deepEqual(
    record?.inbox.map((wake) => [wake.kind, wake.text]),
    [
      ['time', 'first'],
      ['time', 'second'],
    ],
  );
  assert.deepEqual(
    record?.wakes.map((wake) => wake.id),
    ['future'],
  );
});

test('a fourth worker waits its turn, and a freed slot goes to the one that waited longest', async (t) => {
  const p = await projects(t);
  const planVersion = await p.service.writeFile(p.id, 'PLAN.md', plan(6));
  const admit = async (taskId: string, workerId: string, queue = false) => {
    const result = await p.service.admitWorker(p.id, taskId, {
      ...settings(workerId),
      appSessionId: queue ? undefined : workerId,
      planVersion,
      checkCurrent: () => {},
      queuedLaunch: queue ? { harness: 'claude', model: 'default', restart: false } : undefined,
      brief: brief(taskId),
    });
    await result.settle('accepted');
    return result.state === 'queued' ? result.position : result.state;
  };
  assert.equal(await admit('T1', 'W1'), 'working');
  assert.equal(await admit('T2', 'W2'), 'working');
  assert.equal(await admit('T3', 'W3'), 'working');
  // The clock does not move, so only the order of asking separates the two.
  assert.equal(await admit('T5', 'W4', true), 1);
  assert.equal(await admit('T4', 'W5', true), 2);
  assert.deepEqual(await p.service.releaseWorker(p.id, 'W2', 'done'), ['W4']);
  assert.equal(await admit('T6', 'W6', true), 3);
  const expectedWorker = p.service.leadRecord(p.id).tasks[4].workers[0];
  const file = await p.service.readBrief(p.id, 'T5', 'W4');
  const promote = () =>
    p.service.admitWorker(p.id, 'T5', {
      ...settings('W4'),
      appSessionId: 'W4',
      expectedWorker,
      planVersion,
      checkCurrent: () => {},
      brief: brief('T5'),
      baseVersion: file?.version,
    });
  const [first, second] = await Promise.allSettled([promote(), promote()]);
  assert.ok(first.status === 'fulfilled' && first.value.state === 'working');
  assert.equal(second.status, 'rejected');
  await first.value.settle('accepted');
  assert.deepEqual(
    p.service.find(p.id)?.tasks.map((task) => [task.id, task.state]),
    [
      ['T1', 'working'],
      ['T2', 'working'],
      ['T3', 'working'],
      ['T4', 'queued'],
      ['T5', 'working'],
      ['T6', 'queued'],
    ],
  );
});

test('a time wake with no note still reaches the inbox in a form the record can reload', async (t) => {
  const p = await projects(t);
  await p.service.setWake(p.id, { id: 'w1', kind: 'time', at: p.clock.now + 1, note: '' });
  p.clock.now += HOUR;
  await p.service.fireDueWakes(p.id);
  await p.restart();
  assert.equal(p.service.find(p.id)?.inbox.length, 1);
  assert.notEqual(p.service.find(p.id)?.inbox[0]?.text, '');
});

test('a pull request wake replaced while a poll was reading it is not fired or noted by that poll', async (t) => {
  const p = await projects(t);
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: PR, note: 'one' });
  await p.service.setWake(p.id, { id: 'pr', kind: 'pull-request', url: OTHER_PR, note: 'two' });
  await p.service.firePullRequestWake(p.id, 'pr', PR, 'merged');
  await p.service.notePullRequest(p.id, 'pr', PR, { checks: 'passed', review: '' });
  const record = p.service.find(p.id);
  assert.deepEqual(record?.inbox, []);
  assert.deepEqual(record?.wakes, [{ id: 'pr', kind: 'pull-request', url: OTHER_PR, note: 'two' }]);
});

test('a plan edit cannot take out a task that has a worker or is done', async (t) => {
  const p = await projects(t);
  const version = await p.service.writeFile(p.id, 'PLAN.md', plan(3));
  const admission = await p.service.admitWorker(p.id, 'T3', {
    ...settings('W1'),
    appSessionId: 'worker',
    planVersion: version,
    brief: brief('T3'),
    checkCurrent: () => {},
  });
  await admission.settle('accepted');
  await assert.rejects(
    p.service.writeFile(p.id, 'PLAN.md', plan(2), version),
    /T3 still has a worker/,
  );
  assert.equal(p.service.find(p.id)?.tasks.length, 3);
  await p.service.releaseWorker(p.id, 'W1', 'done');
  await p.service.resolveTask(p.id, 'T3', 'Verified', version, () => {});
  await assert.rejects(
    p.service.writeFile(p.id, 'PLAN.md', plan(2), version),
    /T3 has a worker or is done/,
  );
  assert.equal(p.service.read(p.id).tasks[2].state, 'done');
  assert.equal(p.service.read(p.id).tasks[2].id, 'T3');
});

test('wakes that Stop cleared while the lead was taking them do not count against the goal', async (t) => {
  const p = await projects(t);
  await p.service.queueWake(p.id, { kind: 'report', text: 'T1 done' });
  const claimed = await p.service.claimLeadWake(p.id);
  await p.service.stopGoal(p.id);
  await p.service.settleLeadWake(
    p.id,
    claimed.map((wake) => wake.id),
  );
  assert.equal(p.service.find(p.id)?.goalWakes, 0);
});
