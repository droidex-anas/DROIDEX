import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import type { PullRequestListResult } from '../../../types/vcs';
import { usePullRequestList } from './usePullRequestList';

const loadedList: PullRequestListResult = {
  ok: true,
  viewerLogin: 'ana',
  prs: [
    {
      number: 12,
      title: 'Ship the fix',
      state: 'open',
      url: 'https://github.com/acme/app/pull/12',
      isDraft: false,
      headRefName: 'fix',
      baseRefName: 'main',
      mergeable: null,
      reviewDecision: null,
      additions: 4,
      deletions: 1,
      changedFiles: 1,
      createdAt: null,
      updatedAt: null,
      author: 'ana',
      reviewRequests: [],
      reviews: [],
    },
  ],
};

function mountPullRequestList(t: TestContext) {
  const document = {
    nodeType: 9,
    activeElement: null,
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
  };
  const replies: ((result: PullRequestListResult) => void)[] = [];
  const requestedCwds: string[] = [];
  let poll: (() => void) | null = null;
  const window = {
    document,
    HTMLIFrameElement: class {},
    droidex: {
      githubListPrs: (cwd: string) => {
        requestedCwds.push(cwd);
        return new Promise<PullRequestListResult>((resolve) => {
          replies.push(resolve);
        });
      },
    },
    setInterval(callback: () => void) {
      poll = callback;
      return 1;
    },
    clearInterval() {},
  };
  const globals = Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true }).map(
    ([key, value]) => {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      return [key, descriptor] as const;
    },
  );
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    addEventListener() {},
    removeEventListener() {},
    textContent: '',
  };
  let list!: ReturnType<typeof usePullRequestList>;
  function Harness({ cwds }: { cwds: string[] }) {
    list = usePullRequestList(cwds, true);
    return null;
  }
  const root = createRoot(container as unknown as HTMLElement);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  return {
    replies,
    requestedCwds,
    poll: () => poll?.(),
    snapshot: () => list,
    render: (cwds: string[]) => act(async () => root.render(createElement(Harness, { cwds }))),
  };
}

test('a poll during a slow request does not supersede the request that can settle', async (t) => {
  const mounted = mountPullRequestList(t);
  await mounted.render(['/repos/app']);
  assert.equal(mounted.replies.length, 1);

  await act(async () => {
    mounted.poll();
  });
  assert.equal(mounted.replies.length, 1, 'the slow first request stays authoritative');

  await act(async () => {
    mounted.replies[0]?.(loadedList);
  });
  assert.equal(mounted.snapshot().loaded, true);
  assert.equal(mounted.snapshot().prs.length, 1);
  assert.equal(mounted.snapshot().prs[0]?.number, 12);
});

test('changing the repository invalidates the old request instead of waiting behind it', async (t) => {
  const mounted = mountPullRequestList(t);
  await mounted.render(['/repos/one']);
  assert.deepEqual(mounted.requestedCwds, ['/repos/one']);

  await mounted.render(['/repos/two']);
  assert.deepEqual(mounted.requestedCwds, ['/repos/one', '/repos/two']);

  await act(async () => {
    mounted.replies[0]?.(loadedList);
  });
  assert.equal(mounted.snapshot().loaded, false, 'the removed repository cannot settle the list');

  await act(async () => {
    mounted.replies[1]?.(loadedList);
  });
  assert.equal(mounted.snapshot().loaded, true);
  assert.equal(mounted.snapshot().prs.length, 1);
});

test('a refresh retained from the previous repository cannot take ownership of the new one', async (t) => {
  const mounted = mountPullRequestList(t);
  await mounted.render(['/repos/one']);
  const staleRefresh = mounted.snapshot().refresh;

  await mounted.render(['/repos/two']);
  assert.equal(mounted.replies.length, 2);

  await act(async () => {
    staleRefresh();
  });
  assert.equal(mounted.replies.length, 2, 'the stale refresh did not start a request');
  assert.deepEqual(mounted.requestedCwds, ['/repos/one', '/repos/two']);
});
