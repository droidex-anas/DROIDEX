import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectTaskView, ProjectWorkerView } from '@droidex/protocol';
import { groupTasks, shownTaskState } from './taskGroups';

const worker = (id: string, state: ProjectWorkerView['state']): ProjectWorkerView => ({
  id,
  title: 'Build parser',
  label: 'builder',
  harness: 'droid',
  appSessionId: id,
  state,
});
const task = (
  id: string,
  state: ProjectTaskView['state'],
  workers: ProjectWorkerView[] = [],
): ProjectTaskView => ({ id, title: 'Build parser', state, workers });

test('only a task with a worker running or queued is Running; paused and waiting ones are not', () => {
  const tasks = [
    task('T1', 'working', [worker('W1', 'working')]),
    task('T2', 'paused', [worker('W2', 'paused')]),
    task('T3', 'waiting on you', [worker('W3', 'waiting on you')]),
    // One worker waits on the user while its sibling still runs.
    task('T4', 'waiting on you', [worker('W4', 'waiting on you'), worker('W5', 'queued')]),
    task('T5', 'planned'),
    task('T6', 'done', [worker('W6', 'done')]),
  ];
  const ids = (list: ProjectTaskView[]) => list.map((entry) => entry.id);
  const groups = groupTasks(tasks, new Set(['T3', 'T4']));
  assert.deepEqual(ids(groups.running), ['T1', 'T4']);
  assert.deepEqual(ids(groups.paused), ['T2']);
  assert.deepEqual(ids(groups.upNext), ['T5']);
  assert.deepEqual(ids(groups.done), ['T6']);
  assert.equal(shownTaskState(tasks[3]), 'queued');
  assert.equal(shownTaskState(task('T7', 'paused', [worker('W7', 'working')])), 'working');

  // A waiting task whose request has not reached Needs you yet stays in reach.
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T4'])).running), ['T1', 'T3', 'T4']);
  // A paused task that asks something shows once, under Needs you.
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T2'])).paused), []);
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T2'])).held), ['T2']);
  // So does a done task that something still asks about, rather than fold away under Done.
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T6'])).held), ['T6']);
});

test('a task whose workers finished waits on the lead, not in Running', () => {
  const checking = task('T1', 'working', [worker('W1', 'done'), worker('W2', 'stopped')]);
  const reviewing = task('T2', 'working', [worker('W3', 'done'), worker('W4', 'working')]);
  const ids = (list: ProjectTaskView[]) => list.map((entry) => entry.id);
  const groups = groupTasks([checking, reviewing], new Set());
  assert.equal(shownTaskState(checking), 'checking');
  assert.deepEqual(ids(groups.checking), ['T1']);
  assert.deepEqual(ids(groups.running), ['T2']);
  // A paused sibling still has work to do.
  const halfway = task('T3', 'working', [worker('W5', 'done'), worker('W6', 'paused')]);
  assert.equal(shownTaskState(halfway), 'paused');
  assert.deepEqual(ids(groupTasks([halfway], new Set()).paused), ['T3']);
  // Asked about by the lead, it shows under Needs you alone.
  assert.deepEqual(ids(groupTasks([checking], new Set(['T1'])).held), ['T1']);
});
