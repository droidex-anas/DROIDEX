import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectTaskView, ProjectWorkerState } from '@droidex/protocol';
import { initialState, StaticStoreProvider } from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { WorkerDetail } from './WorkerDetail';

const URL = 'https://github.com/o/r/pull/7';
const task: ProjectTaskView = { id: 'T1', state: 'done', workers: [] };

function render(state: ProjectWorkerState, archived = false): string {
  const worker = {
    id: 'W1',
    label: 'builder',
    harness: 'droid' as const,
    appSessionId: 'w1',
    state,
    pullRequestUrl: URL,
  };
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: { ...initialState, sessions: { w1: sessionSummary('w1', { cwd: '/repo' }) } },
      dispatch: () => {},
      children: createElement(WorkerDetail, { task, worker, archived, onOpenHandoff: () => {} }),
    }),
  );
}

test("a done worker's open PR keeps Auto-fix PR, while it takes no messages", () => {
  const done = render('done');
  assert.match(done, /Auto-fix PR/);
  assert.doesNotMatch(done, /Message W1/);
});

test("a paused, queued or stopped worker's PR, or an archived Project's, only links out", () => {
  const states: ProjectWorkerState[] = ['paused', 'queued', 'stopped'];
  for (const html of [...states.map((state) => render(state)), render('done', true)]) {
    assert.doesNotMatch(html, /Auto-fix PR/);
    assert.match(html, /pull\/7/);
    assert.doesNotMatch(html, /Message W1/);
  }
});
