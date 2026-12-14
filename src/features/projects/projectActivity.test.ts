import test from 'node:test';
import assert from 'node:assert/strict';
import type { PrAutoFixWatch, ProjectView } from '@droidex/protocol';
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
      state: 'done',
      workers: [
        { id: 'W1', label: 'builder', harness: 'droid', appSessionId: 'w1', state: 'done' },
      ],
    },
    {
      id: 'T2',
      state: 'working',
      workers: [
        { id: 'W2', label: 'builder', harness: 'droid', appSessionId: 'w2', state: 'working' },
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
const watch = (appSessionId: string, status: PrAutoFixWatch['status']): PrAutoFixWatch => ({
  appSessionId,
  repoCwd: '/repo',
  enabled: true,
  status,
  maxWakes: 10,
  wakesUsed: 0,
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
        state: 'paused',
        workers: [
          { id: 'W3', label: 'builder', harness: 'droid', appSessionId: 'w3', state: 'paused' },
        ],
      },
    ],
  };
  const ids = projectSessionIds(paused);
  assert.deepEqual(ids, ['lead', 'w3']);
  assert.equal(projectIsBusy(ids, { w3: running('w3') }), true);
  assert.equal(projectIsWatching(ids, { w3: watch('w3', 'watching') }), true);
});

test('a Project is watching while Auto-fix PR watches its lead or a worker at work', () => {
  const ids = projectSessionIds(project);
  assert.equal(projectIsWatching(ids, { w2: watch('w2', 'fixing') }), true);
  assert.equal(projectIsWatching(ids, { lead: watch('lead', 'watching') }), true);
  assert.equal(projectIsWatching(ids, { w1: watch('w1', 'watching') }), false);
  assert.equal(projectIsWatching(ids, { lead: watch('lead', 'paused') }), false);
});
