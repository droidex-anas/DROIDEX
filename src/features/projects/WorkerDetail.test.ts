import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProjectView, ProjectWorkerState } from '@droidex/protocol';
import { initialState, StaticStoreProvider } from '../../hooks/useStore';
import { sessionSummary } from '../../test/sessionSummary';
import { WorkerDetail } from './WorkerDetail';

const URL = 'https://github.com/o/r/pull/7';
const title = 'Parse nested blocks';

// `linkedOnly`: the worker never reported its PR; only its chat linked it.
function render(state: ProjectWorkerState, archived = false, linkedOnly = false): string {
  const worker = {
    id: 'W1',
    title,
    label: 'builder',
    harness: 'droid' as const,
    appSessionId: 'w1',
    state,
    pullRequestUrl: linkedOnly ? undefined : URL,
  };
  const project = {
    id: 'p',
    lead: { provider: 'droid' },
    tasks: [{ id: 'T1', title, state: 'done', workers: [worker] }],
    ...(archived && { archivedAt: 1 }),
  } as unknown as ProjectView;
  const link = { url: URL, number: 7, title: 'Parser', state: 'OPEN', isDraft: false };
  return renderToStaticMarkup(
    createElement(StaticStoreProvider, {
      state: {
        ...initialState,
        sessions: { w1: sessionSummary('w1', { cwd: '/repo' }) },
        chatMetadata: linkedOnly ? { w1: { pullRequests: [{ ...link, headRefName: 'p' }] } } : {},
      },
      dispatch: () => {},
      children: createElement(WorkerDetail, {
        project,
        taskId: 'T1',
        worker,
        onOpenHandoff: () => {},
        onOpenFile: () => {},
      }),
    }),
  );
}

test("a done worker's open PR keeps Auto-fix PR, while it takes no messages", () => {
  const done = render('done');
  assert.match(done, /Auto-fix PR/);
  assert.doesNotMatch(done, /Message Parse nested blocks/);
});

test("a paused, queued or stopped worker's PR, or an archived Project's, only links out", () => {
  const states: ProjectWorkerState[] = ['paused', 'queued', 'stopped'];
  const archived = [render('done', true), render('working', true)];
  const linked = states.map((state) => render(state, false, true));
  for (const html of [...states.map((state) => render(state)), ...archived, ...linked]) {
    assert.doesNotMatch(html, /Auto-fix PR/);
    assert.match(html, /aria-label="Open pull request #7"/);
    assert.doesNotMatch(html, /Message Parse nested blocks/);
  }
});
