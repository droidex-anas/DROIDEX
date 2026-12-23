import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChildSessionSummary } from '@droidex/protocol';
import { childSummary } from '../../test/childSummary';
import {
  agentListSections,
  agentTally,
  buildAgentRows,
  dockedAgents,
  foldAgentRows,
} from './agentMonitorModel';

const agent = (childSessionId: string, overrides: Partial<ChildSessionSummary> = {}) =>
  childSummary('parent', childSessionId, { status: 'running', startedAt: 1_000, ...overrides });
const launch = (id: string) => ({
  group: 'Audit',
  phase: 'Look',
  spawnLink: { kind: 'tool-use' as const, id },
});
const rowsOf = (agents: ChildSessionSummary[], turnLive = true) =>
  buildAgentRows({ agents, models: [], provider: undefined, turnLive });
const idsOf = (agents: readonly ChildSessionSummary[]) => agents.map((a) => a.childSessionId);

test('the docked card holds every run still at work, whole, and no other', () => {
  const failed = agent('failed', { ...launch('call-1'), status: 'failed', settledAt: 2_000 });
  const relaunch = [
    agent('done', { ...launch('call-2'), status: 'completed', startedAt: 3_000 }),
    agent('working', { ...launch('call-2'), startedAt: 90_000 }),
  ];
  const earlier = agent('earlier', { status: 'completed', startedAt: 4_000 });
  const plain = agent('plain', { startedAt: 60_000 });

  // The first launch of the same workflow is over, however alike its agents are.
  assert.deepEqual(idsOf(dockedAgents([failed, ...relaunch, earlier, plain], false)), [
    'done',
    'working',
    'plain',
  ]);

  // Between two phases nobody works, yet the workflow has not ended.
  const between = agent('between', {
    ...launch('call-3'),
    status: 'completed',
    groupRunning: true,
  });
  assert.deepEqual(idsOf(dockedAgents([between], false)), ['between']);
  assert.deepEqual(dockedAgents([{ ...between, groupRunning: false }], false), []);
});

test('an agent nothing reported on stops starting once the turn is over', () => {
  const pending = agent('pending', { status: 'pending' });
  assert.equal(rowsOf([pending], true)[0].status, 'pending');
  assert.equal(rowsOf([pending], false)[0].status, 'paused');
  assert.deepEqual(dockedAgents([pending], false), []);
});

test('a fold never hides an agent at work and keeps the order it was given', () => {
  const rows = rowsOf([
    agent('a', { status: 'completed', startedAt: 1, settledAt: 10 }),
    agent('b', { status: 'completed', startedAt: 2, settledAt: 20 }),
    agent('c', { startedAt: 3 }),
    agent('d', { startedAt: 4 }),
  ]);
  const kept = (limit: number) => foldAgentRows(rows, limit).map((row) => row.child.childSessionId);
  assert.deepEqual(kept(3), ['b', 'c', 'd']);
  assert.deepEqual(kept(1), ['c', 'd']);
});

test('the list puts what is working first and each finished launch by itself', () => {
  const sections = agentListSections(
    rowsOf([
      agent('old', { status: 'completed', startedAt: 1, settledAt: 2 }),
      agent('failed', { ...launch('call-1'), status: 'failed', startedAt: 3, settledAt: 4 }),
      agent('working', { ...launch('call-2'), startedAt: 5 }),
      agent('plain', { startedAt: 6 }),
    ]),
  );
  assert.deepEqual(
    sections.map((section) => [section.label, section.rows.map((row) => row.child.childSessionId)]),
    [
      ['Audit · Look', ['working']],
      ['Active', ['plain']],
      ['Audit · Look', ['failed']],
      ['Done', ['old']],
    ],
  );
});

test('a tally says who is at work, else how the group ended', () => {
  assert.equal(agentTally(['running', 'running']), '2 working');
  assert.equal(agentTally(['running', 'completed', 'failed']), '1 of 3 working');
  assert.equal(agentTally(['completed', 'failed', 'completed']), '1 failed · 2 done');
});
