import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectTaskView, ProjectWorkerState } from '@droidex/protocol';
import { initialState, StaticStoreProvider } from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { WorkerDetail } from './WorkerDetail';

const URL = 'https://github.com/o/r/pull/7';
const task: ProjectTaskView = {
  id: 'T1',
  title: 'Parse nested blocks',
  state: 'done',
  workers: [],
};

// `linkedOnly`: the worker never reported its PR; only its chat linked it.
function render(state: ProjectWorkerState, archived = false, linkedOnly = false): string {
  const worker = {
    id: 'W1',
    title: task.title,
    label: 'builder',
    harness: 'droid' as const,
    appSessionId: 'w1',
    state,
    pullRequestUrl: linkedOnly ? undefined : URL,
  };
  const link = { url: URL, number: 7, title: 'Parser', state: 'OPEN', isDraft: false };
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: {
        ...initialState,
        sessions: { w1: sessionSummary('w1', { cwd: '/repo' }) },
        chatMetadata: linkedOnly ? { w1: { pullRequests: [{ ...link, headRefName: 'p' }] } } : {},
      },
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
  const archived = [render('done', true), render('working', true)];
  const linked = states.map((state) => render(state, false, true));
  for (const html of [...states.map((state) => render(state)), ...archived, ...linked]) {
    assert.doesNotMatch(html, /Auto-fix PR/);
    assert.match(html, /pull\/7/);
    assert.doesNotMatch(html, /Message W1/);
  }
});
