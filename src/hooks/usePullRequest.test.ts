import { createProbeContainer } from '../lib/domShim';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { PrWatch } from '@droidex/protocol';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import type { PullRequest } from '../types/vcs';
import { usePullRequest } from './usePullRequest';
import { initialState, StaticStoreProvider } from './useStore';

const prUrl = 'https://github.com/acme/app/pull/12';

/** The hook in a chat on a pull request's branch, with a GitHub that counts its lookups. */
function mountPullRequest(t: TestContext) {
  const github = { state: 'open', lookups: 0 };
  let poll: (() => void) | undefined;
  Object.assign(window, {
    droidex: {
      githubDetectPr: async () => {
        github.lookups += 1;
        const pr = { number: 12, title: 'Fix', state: github.state, url: prUrl, checks: 'pending' };
        return { ok: true, pr };
      },
    },
    setInterval(callback: () => void) {
      poll = callback;
      return 1;
    },
    clearInterval() {
      poll = undefined;
    },
  });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let shown: PullRequest | null = null;
  function Harness() {
    shown = usePullRequest('/repo', 'fix', { enabled: true, appSessionId: 'chat' }).pr;
    return null;
  }
  const root = createRoot(createProbeContainer() as unknown as HTMLElement);
  t.after(() => act(async () => root.unmount()));
  return {
    github,
    shown: () => shown,
    poll: () => act(async () => poll?.()),
    render: (watch?: Partial<PrWatch>) => {
      const prWatches = watch
        ? { [prUrl]: { prUrl, prNumber: 12, chats: ['chat'], ...watch } }
        : {};
      const store = { state: { ...initialState, prWatches }, dispatch: () => undefined };
      return act(async () =>
        root.render(createElement(StaticStoreProvider, store, createElement(Harness))),
      );
    },
  };
}

test('an open pull request DROIDEX watches shows what its watch read, and is not looked up again until it ends', async (t) => {
  const panel = mountPullRequest(t);
  await panel.render();
  await panel.poll();
  assert.equal(panel.github.lookups, 2);

  await panel.render({});
  await panel.poll();
  assert.equal(panel.github.lookups, 3, 'the new watch has read nothing yet');

  const checks = { passed: 1, failed: 1, pending: 0, failing: ['lint'] };
  await panel.render({ prState: 'OPEN', checks });
  await panel.poll();
  assert.equal(panel.github.lookups, 3);
  assert.equal(panel.shown()?.checks, 'fail');

  panel.github.state = 'closed';
  await panel.render({ prState: 'CLOSED', checks });
  assert.equal(panel.github.lookups, 4);
  assert.equal(panel.shown()?.state, 'closed');

  // The watch reads a closed pull request no more, so it cannot say this one was reopened.
  panel.github.state = 'open';
  await panel.poll();
  assert.equal(panel.shown()?.state, 'open');
});
