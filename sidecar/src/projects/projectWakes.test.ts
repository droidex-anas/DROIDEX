import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { ProjectService, WAKE_CAP, WAKE_CAP_ITEM_ID } from './ProjectService.js';

const HOUR = 60 * 60_000;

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
    record?.waiting.map((item) => [item.id, item.options]),
    [[WAKE_CAP_ITEM_ID, ['Continue', 'Stop']]],
  );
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

test('Stop drops what was held and the stored wakes, and clears the item', async (t) => {
  const p = await projects(t);
  await reachCap(p);
  await p.service.setWake(p.id, { id: 'w1', kind: 'time', at: p.clock.now + HOUR, note: 'look' });
  await p.service.queueWake(p.id, { kind: 'report', text: 'held report' });
  await p.wakeLead();
  await p.service.stopGoal(p.id);
  const record = p.service.find(p.id);
  assert.deepEqual([record?.inbox, record?.wakes, record?.waiting], [[], [], []]);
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
  await p.service.notePullRequest(p.id, 'pr', { checks: 'pending', review: '' });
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
  await p.service.writeFile(p.id, 'PLAN.md', plan(6));
  const admit = (task: string) => p.service.admitWorker(p.id, task);
  assert.deepEqual(await admit('T1'), { state: 'working' });
  assert.deepEqual(await admit('T2'), { state: 'working' });
  assert.deepEqual(await admit('T3'), { state: 'working' });
  p.clock.now += 1;
  assert.deepEqual(await admit('T4'), { state: 'queued', position: 1 });
  p.clock.now += 1;
  assert.deepEqual(await admit('T5'), { state: 'queued', position: 2 });
  // Asking again keeps the place in line.
  assert.deepEqual(await admit('T4'), { state: 'queued', position: 1 });

  assert.deepEqual(await p.service.releaseWorker(p.id, 'T2', 'done'), ['T4']);
  // T6 cannot take the free slot ahead of T4 and T5.
  assert.deepEqual(await admit('T6'), { state: 'queued', position: 3 });
  assert.deepEqual(await admit('T4'), { state: 'working' });
  assert.deepEqual(
    p.service.find(p.id)?.tasks.map((task) => [task.id, task.state]),
    [
      ['T1', 'working'],
      ['T2', 'done'],
      ['T3', 'working'],
      ['T4', 'working'],
      ['T5', 'queued'],
      ['T6', 'queued'],
    ],
  );
});
