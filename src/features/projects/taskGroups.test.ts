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

test('only a task with a worker on it is in progress; paused ones need the user and queued ones are up next', () => {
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
  assert.deepEqual(ids(groups.inProgress), ['T1']);
  assert.deepEqual(ids(groups.needsYou), ['T2', 'T3', 'T4']);
  assert.deepEqual(ids(groups.upNext), ['T5']);
  assert.deepEqual(ids(groups.done), ['T6']);
  assert.equal(shownTaskState(tasks[3]), 'queued');
  assert.equal(shownTaskState(task('T7', 'paused', [worker('W7', 'working')])), 'working');

  // A waiting task whose request has not reached Needs you yet stays in reach.
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T4'])).inProgress), ['T1', 'T3']);
  // A queued task waits for a free slot.
  assert.deepEqual(ids(groupTasks(tasks, new Set()).upNext), ['T4', 'T5']);
  // A done task that something still asks about shows under Needs you, rather than fold away under Done.
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T6'])).needsYou), ['T2', 'T6']);
  // A question from a task whose worker still runs puts it under Needs you.
  assert.deepEqual(ids(groupTasks(tasks, new Set(['T1'])).needsYou), ['T1', 'T2']);
});

test('a task whose workers finished stays in progress while the lead checks it', () => {
  const checking = task('T1', 'working', [worker('W1', 'done'), worker('W2', 'stopped')]);
  const reviewing = task('T2', 'working', [worker('W3', 'done'), worker('W4', 'working')]);
  const ids = (list: ProjectTaskView[]) => list.map((entry) => entry.id);
  const groups = groupTasks([checking, reviewing], new Set());
  assert.equal(shownTaskState(checking), 'checking');
  assert.deepEqual(ids(groups.inProgress), ['T1', 'T2']);
  // A paused sibling still has work to do.
  const halfway = task('T3', 'working', [worker('W5', 'done'), worker('W6', 'paused')]);
  assert.equal(shownTaskState(halfway), 'paused');
  assert.deepEqual(ids(groupTasks([halfway], new Set()).needsYou), ['T3']);
  // Asked about by the lead, it shows under Needs you.
  assert.deepEqual(ids(groupTasks([checking], new Set(['T1'])).needsYou), ['T1']);
});
