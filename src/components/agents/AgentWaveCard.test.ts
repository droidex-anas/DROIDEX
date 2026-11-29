import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChildSessionSummary } from '@droidex/protocol';
import { childStreamSnapshot } from '../../lib/childSessionStream';
import { sameWaveMonitor } from './AgentWaveCard';
import type { AgentMonitorData } from './AgentMonitorCard';

function child(childSessionId: string, toolUseId: string): ChildSessionSummary {
  return {
    childSessionId,
    parentAppSessionId: 'parent',
    status: 'working',
    spawnLink: { kind: 'tool-use', id: toolUseId },
  } as ChildSessionSummary;
}

const NO_MODELS: AgentMonitorData['models'] = [];

function monitor(
  sessions: ChildSessionSummary[],
  snapshots?: AgentMonitorData['snapshots'],
  models: AgentMonitorData['models'] = NO_MODELS,
): AgentMonitorData {
  return { sessions, models, ...(snapshots !== undefined ? { snapshots } : {}) };
}

function snapshotMap(children: ChildSessionSummary[]): AgentMonitorData['snapshots'] {
  return new Map(
    children.map((entry) => [entry.childSessionId, childStreamSnapshot(entry, undefined)]),
  );
}

const spawns = [{ toolUseId: 'tu-a', id: 'spawn-a', ts: 1 }];

test('a wave monitor skips sibling movement but re-renders when its own inputs move', () => {
  const own = child('child-a', 'tu-a');
  const sibling = child('child-b', 'tu-b');
  const base = monitor([own], snapshotMap([own]));
  const before = monitor([own, sibling], snapshotMap([own, sibling]));
  const settledSibling = { ...sibling, status: 'completed' } as ChildSessionSummary;
  const afterSnapshots = new Map([
    [own.childSessionId, before.snapshots?.get(own.childSessionId)],
    [settledSibling.childSessionId, childStreamSnapshot(settledSibling, undefined)],
  ]) as AgentMonitorData['snapshots'];
  assert.equal(
    sameWaveMonitor(before, monitor([own, settledSibling], afterSnapshots), spawns),
    true,
  );
  assert.equal(sameWaveMonitor(base, base, spawns), true);

  const replacedChild = { ...own, status: 'completed' } as ChildSessionSummary;
  const movedSnapshot = new Map([
    [own.childSessionId, { ...childStreamSnapshot(own, undefined), step: 'new step' }],
  ]);
  const partial = monitor([own], new Map());
  for (const next of [
    monitor([replacedChild], snapshotMap([replacedChild])),
    monitor([own], movedSnapshot as AgentMonitorData['snapshots']),
    monitor([], snapshotMap([])),
    monitor([own], snapshotMap([own]), [{}] as never),
    partial,
  ]) {
    assert.equal(sameWaveMonitor(base, next, spawns), false);
  }
  assert.equal(sameWaveMonitor(partial, base, spawns), false);
  assert.equal(sameWaveMonitor(partial, partial, spawns), true);
});
