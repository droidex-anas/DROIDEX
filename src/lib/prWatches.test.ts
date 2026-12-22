import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrWatch } from '@droidex/protocol';
import { isServerEvent } from '@droidex/protocol/wire';
import { adaptEvent } from '../hooks/storeEvents';
import { initialState, reducer } from '../hooks/useStore';
import { sessionSummary } from '../test/sessionSummary';
import { prNewsAt } from './prWatches';
import { sessionIsUnread } from './sessions';
import { chatPrUrls, shownPullRequest } from './shownPullRequest';

const url = 'https://github.com/Org/Repo/pull/7';
const prUrl = url.toLowerCase();
const link = { url, number: 7, title: 'Parser', state: 'open', isDraft: false, headRefName: 'p' };
const watch = (read: Partial<PrWatch>): PrWatch => ({ prUrl, prNumber: 7, chats: ['a'], ...read });

function apply(state: typeof initialState, event: unknown) {
  assert.ok(isServerEvent(event));
  const action = adaptEvent(event);
  assert.ok(action);
  return reducer(state, action);
}
const updated = (state: typeof initialState, read: Partial<PrWatch>) =>
  apply(state, { type: 'pr_watch.updated', prUrl, watch: watch(read) });

test('what a watch reads shows in every chat linked to the PR, unless they know better', () => {
  const chats = {
    a: { pullRequests: [{ ...link, observedAt: 100 }] },
    b: { pullRequests: [link] },
  };
  const start = { ...initialState, chatMetadata: chats };
  const states = (state: typeof initialState) =>
    ['a', 'b'].map((id) => shownPullRequest(prUrl, state.chatMetadata[id], state.prWatches).state);
  // A PR reopened since the watch last looked is open.
  assert.deepEqual(states(updated(start, { prState: 'CLOSED', lastCheckedAt: 50 })), [
    'open',
    'closed',
  ]);
  const merged = apply(start, {
    type: 'pr_watch.snapshot',
    prWatches: [watch({ prState: 'MERGED', lastCheckedAt: 50 })],
  });
  assert.deepEqual(states(merged), ['merged', 'merged']);
  const again = updated(merged, { prState: 'MERGED', lastCheckedAt: 60 });
  assert.equal(again.chatMetadata, merged.chatMetadata, 'the same read is not saved again');
  const late = updated(merged, { prState: 'OPEN', lastCheckedAt: 60 });
  assert.deepEqual(states(late), ['merged', 'merged'], 'nothing reopens a merged PR');
  assert.deepEqual(apply(merged, { type: 'pr_watch.updated', prUrl, watch: null }).prWatches, {});
});

test('a chat shows its own PR and the others it follows, each once', () => {
  const other = 'https://github.com/org/repo/pull/9';
  const watches = {
    [prUrl]: watch({ prState: 'OPEN', title: 'Parser' }),
    [other]: { ...watch({}), prUrl: other, prNumber: 9 },
  };
  assert.deepEqual(chatPrUrls({ pullRequests: [link] }, watches, 'a'), [url, other]);
  assert.deepEqual(chatPrUrls(undefined, watches, 'b'), []);
  assert.equal(shownPullRequest(prUrl, undefined, watches).title, 'Parser');
});

test('news on a followed PR makes a chat unread until it is opened', () => {
  const session = { ...sessionSummary('a'), updatedAt: 10 };
  const newsAt = prNewsAt({ [prUrl]: watch({ newsAt: 30 }) }, 'a');
  assert.ok(sessionIsUnread(session, null, 20, newsAt));
  assert.ok(!sessionIsUnread(session, null, 40, newsAt));
  assert.ok(!sessionIsUnread(session, 'a', 20, newsAt));
  assert.equal(prNewsAt({ [prUrl]: watch({ newsAt: 30 }) }, 'b'), undefined);
});
