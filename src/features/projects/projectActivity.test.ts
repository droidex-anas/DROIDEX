import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectView, PrWatch } from '@droidex/protocol';
import type { PrWatches } from '../../lib/prWatches';
import { sessionSummary } from '../../test/sessionSummary';
import {
  leadIsRunning,
  projectIsBusy,
  projectIsWatching,
  projectSessionIds,
  workerIsRunning,
} from './projectActivity';
import { taskStatus } from './statusWords';

const project: ProjectView = {
  id: 'p',
  name: 'Parser',
  goal: 'Rewrite the parser',
  cwd: '/repo',
  folder: '/projects/p',
  lead: { provider: 'droid', appSessionId: 'lead' },
  tasks: [
    {
      id: 'T1',
      title: 'Parse nested blocks',
      state: 'done',
      workers: [
        {
          id: 'W1',
          title: 'Parse nested blocks',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'w1',
          state: 'done',
        },
      ],
    },
    {
      id: 'T2',
      title: 'Test the parser',
      state: 'working',
      workers: [
        {
          id: 'W2',
          title: 'Test the parser',
          label: 'builder',
          harness: 'droid',
          appSessionId: 'w2',
          state: 'working',
        },
      ],
    },
  ],
  waiting: [],
  createdAt: 1,
  updatedAt: 1,
};

const running = (appSessionId: string) =>
  sessionSummary(appSessionId, {
    cwd: '/repo',
    autonomy: 'off',
    phase: 'running',
    streaming: true,
  });
const watch = (
  appSessionId: string,
  status: NonNullable<PrWatch['autoFix']>['status'],
): PrWatches => ({
  pr: {
    prUrl: 'pr',
    prNumber: 7,
    chats: ['reader', appSessionId],
    autoFix: { appSessionId, status, maxWakes: 5, wakesUsed: 0 },
  },
});

test('a finished worker winding down its last turn leaves the Project idle', () => {
  const ids = projectSessionIds(project);
  assert.deepEqual(ids, ['lead', 'w2']);
  assert.equal(projectIsBusy(ids, { w1: running('w1') }), false);
  assert.equal(projectIsBusy(ids, { w2: running('w2') }), true);
});

test('a worker on its task reads Working only while its chat takes a turn', () => {
  const task = project.tasks[1];
  const words = (sessions: Parameters<typeof workerIsRunning>[1]) =>
    taskStatus(task, undefined, {
      runner: task.workers.find((worker) => workerIsRunning(worker, sessions)),
      leadRunning: false,
    }).text;
  assert.equal(words({ w2: running('w2') }), 'Working on Droid');
  assert.equal(words({ w2: { ...running('w2'), streaming: false } }), 'Idle on Droid');
  // Its chat is still opening.
  assert.equal(words({}), 'Working on Droid');
});

test('a task whose workers finished reads as checked only while the lead takes a turn', () => {
  const [{ workers }, working] = project.tasks;
  const status = (sessions: Parameters<typeof leadIsRunning>[1], pullRequestOpen = false) => {
    const { text, live } = taskStatus({ ...working, workers }, undefined, {
      runner: undefined,
      leadRunning: leadIsRunning(project, sessions),
      pullRequestOpen,
    });
    return { text, live };
  };
  const asleep = { lead: { ...running('lead'), streaming: false } };
  const checking = { text: 'The lead is checking the result', live: true };
  assert.deepEqual(status({ lead: running('lead') }, true), checking);
  assert.deepEqual(status(asleep, true), { text: 'Waiting on its pull request', live: false });
  assert.deepEqual(status(asleep), { text: 'Waiting for the lead', live: false });
  // Its chat is still loading, which an archived Project's never does.
  assert.deepEqual(status({}), checking);
  assert.equal(leadIsRunning({ ...project, archivedAt: 2 }, {}), false);
  // A replacement that has not started has no chat to check anything in.
  assert.equal(leadIsRunning({ ...project, lead: { provider: 'droid' } }, {}), false);
});

test("a paused worker's chat still counts: it can take a turn or be watched", () => {
  const paused: ProjectView = {
    ...project,
    tasks: [
      {
        id: 'T3',
        title: 'Review parser changes',
        state: 'paused',
        workers: [
          {
            id: 'W3',
            title: 'Review parser changes',
            label: 'builder',
            harness: 'droid',
            appSessionId: 'w3',
            state: 'paused',
          },
        ],
      },
    ],
  };
  const ids = projectSessionIds(paused);
  assert.deepEqual(ids, ['lead', 'w3']);
  assert.equal(projectIsBusy(ids, { w3: running('w3') }), true);
  assert.equal(projectIsWatching(paused, watch('w3', 'watching')), true);
});

test('a Project is watching while Auto-fix is on for its lead or a worker not stopped', () => {
  assert.equal(projectIsWatching(project, watch('w2', 'fixing')), true);
  assert.equal(projectIsWatching(project, watch('lead', 'watching')), true);
  assert.equal(projectIsWatching(project, watch('lead', 'paused')), false);
  // A done worker's open PR keeps its watch; a stopped worker's does not count.
  assert.equal(projectIsWatching(project, watch('w1', 'watching')), true);
  const [done] = project.tasks;
  const stopped: ProjectView = {
    ...project,
    tasks: [{ ...done, workers: done.workers.map((worker) => ({ ...worker, state: 'stopped' })) }],
  };
  assert.equal(projectIsWatching(stopped, watch('w1', 'fixing')), false);
});
