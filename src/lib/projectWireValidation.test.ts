import assert from 'node:assert/strict';
import test from 'node:test';

import { isServerEvent } from '@droidex/protocol/wire';

function assertAccepted(event: unknown): void {
  assert.equal(isServerEvent(event), true, JSON.stringify(event));
}

function assertRejected(event: unknown): void {
  assert.equal(isServerEvent(event), false, JSON.stringify(event));
}

test('project events accept the shapes the runtime sends and reject malformed ones', () => {
  const project = {
    id: 'project-1',
    name: 'Ship search',
    goal: 'Make search fast',
    cwd: '/repo',
    folder: '/projects/project-1',
    lead: { provider: 'droid', appSessionId: 'app-1' },
    earlierLeads: [{ provider: 'claude', appSessionId: 'app-0' }],
    tasks: [
      {
        id: 'T1',
        title: 'Index the catalogue',
        workers: [
          {
            id: 'W1',
            title: 'Build the index',
            label: 'builder',
            harness: 'droid',
            appSessionId: 'app-2',
            pullRequestUrl: 'https://github.com/o/r/pull/1',
            state: 'working',
            lastReport: 'Indexed the catalogue.',
            reportedAt: 2,
          },
        ],
        state: 'working',
      },
    ],
    waiting: [
      { id: 'w1', kind: 'question', taskId: 'T1', text: 'Ship?', options: [], createdAt: 1 },
    ],
    createdAt: 1,
    updatedAt: 2,
  };
  assertAccepted({ type: 'projects.snapshot', projects: [project] });
  for (const change of [
    { lead: { provider: 'x' } },
    { earlierLeads: [{ provider: 'claude' }] },
    { earlierLeads: [{ provider: 'droid', appSessionId: 'app-1' }] },
    { earlierLeads: [project.earlierLeads[0], project.earlierLeads[0]] },
    {
      tasks: [
        { ...project.tasks[0], workers: [{ ...project.tasks[0].workers[0], reportedAt: 'now' }] },
      ],
    },
    { folder: '' },
    { tasks: [{ ...project.tasks[0], state: 'stuck' }] },
    { waiting: [{ ...project.waiting[0], kind: 'gossip' }] },
  ]) {
    assertRejected({ type: 'projects.snapshot', projects: [{ ...project, ...change }] });
  }

  const [working] = project.tasks;
  assertRejected({
    type: 'projects.snapshot',
    projects: [{ ...project, tasks: [{ ...working, title: undefined }] }],
  });
  assertRejected({
    type: 'projects.snapshot',
    projects: [
      { ...project, tasks: [{ ...working, workers: [{ ...working.workers[0], title: 1 }] }] },
    ],
  });
  const plannedWorker = { ...working, workers: [{ ...working.workers[0], state: 'planned' }] };
  assertRejected({ type: 'projects.snapshot', projects: [{ ...project, tasks: [plannedWorker] }] });
  const twice = { ...project, tasks: [working, { ...working, id: 'T2' }] };
  assertRejected({ type: 'projects.snapshot', projects: [twice] });

  const result = { type: 'project.result', requestId: 'request-1' };
  assertAccepted({ ...result, ok: true });
  assertAccepted({ ...result, ok: true, project });
  assertAccepted({ ...result, ok: false, error: 'Project not found.' });
  assertRejected({ ...result, ok: false });
  assertRejected({ ...result, ok: true, project: { ...project, archivedAt: 'yesterday' } });

  const files = { type: 'project.files.result', requestId: 'request-2', ok: true };
  assertAccepted({ ...files, files: [{ path: 'PLAN.md', version: 'v1', updatedAt: 3 }] });
  assertRejected({ ...files, files: [{ path: 'PLAN.md', updatedAt: 3 }] });

  const file = { type: 'project.file.result', requestId: 'request-3', ok: true, path: 'PLAN.md' };
  assertAccepted({ ...file, content: '', version: 'v1' });
  assertRejected({ ...file, content: null, version: 'v1' });

  const plan = { type: 'project.plan.result', requestId: 'request-4', ok: true };
  const task = {
    id: 'T1',
    title: 'Index',
    owner: 'builder',
    harness: 'codex',
    order: 1,
    doneWhen: 'Tests pass',
    assumptions: [],
  };
  assertAccepted({ ...plan, plan: null });
  assertAccepted({ ...plan, plan: { goal: 'Fast search', tasks: [task] } });
  assertRejected({ ...plan, plan: { goal: 'Fast search', tasks: [{ ...task, harness: 'x' }] } });
});
