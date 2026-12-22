import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectView, PrWatch } from '@droidex/protocol';
import type { PrWatches } from '../../lib/prWatches';
import { sessionSummary } from '../../test/sessionSummary';
import { projectIsBusy, projectIsWatching, projectSessionIds } from './projectActivity';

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
