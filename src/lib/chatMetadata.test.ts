import assert from 'node:assert/strict';
import test from 'node:test';
import { withLocalStorageMap } from '../test/localStorage';
import {
  loadChatMetadata,
  linkChatsPullRequest,
  saveChatMetadata,
  type ChatMetadataMap,
} from './chatMetadata';

/** Loads metadata from a stored payload: an object is JSON-encoded, a string is stored as is. */
function loadStored(payload: unknown): ChatMetadataMap {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  let loaded: ChatMetadataMap = {};
  withLocalStorageMap({ 'droid-chat-metadata': raw }, () => {
    loaded = loadChatMetadata();
  });
  return loaded;
}

function pullRequest(number: number, title = 'PR') {
  return {
    number,
    url: `https://github.com/team/repo/pull/${number}`,
    title,
    state: 'OPEN',
    isDraft: false,
    headRefName: 'branch',
  };
}

test('chat metadata round-trips through localStorage and loads sanitize corrupt payloads', () => {
  withLocalStorageMap({}, () => {
    saveChatMetadata({ s1: { displayTitle: 'Renamed everywhere', archivedAt: 200 } });
    assert.deepEqual(loadChatMetadata(), {
      s1: { displayTitle: 'Renamed everywhere', archivedAt: 200 },
    });
  });

  assert.deepEqual(
    loadStored({
      ok: { pinnedAt: 1, displayTitle: 'Nice chat' },
      blankTitle: { displayTitle: '   ' },
      wrongTitleType: { displayTitle: 42 },
      empty: {},
      junk: 'nope',
      badStamps: { pinnedAt: 'soon', archivedAt: null },
      partial: { deletedAt: 9, pinnedAt: null },
    }),
    {
      ok: { pinnedAt: 1, displayTitle: 'Nice chat' },
      partial: { deletedAt: 9 },
    },
  );
  assert.deepEqual(loadStored('not json{'), {});
  assert.deepEqual(loadStored('[1,2]'), {});
});

test('automatic PR discovery preserves names and pins and does not churn a full cache', () => {
  const pr = { ...pullRequest(42, 'Sidebar'), headRefName: 'sidebar' };
  const original: ChatMetadataMap = {
    important: { displayTitle: 'Keep this name', pinnedAt: 1 },
    hidden: { deletedAt: 2 },
  };
  const ids = Array.from({ length: 1100 }, (_, index) => `chat-${String(index)}`);
  const linked = linkChatsPullRequest(original, ids, pr);
  assert.ok(linked);
  // Organization is the sidecar's, so only PR-only entries count against the cap.
  assert.equal(Object.keys(linked).length, 1002);
  assert.deepEqual(linked.important, original.important);
  assert.equal(linkChatsPullRequest(linked, ids, pr), null);
  // A read stamps the link only when it says something new.
  const seen = linkChatsPullRequest(linked, ['chat-0'], { ...pr, observedAt: 10 });
  assert.ok(seen);
  assert.equal(seen['chat-0']?.pullRequests?.[0]?.observedAt, 10);
  assert.equal(linkChatsPullRequest(seen, ['chat-0'], { ...pr, observedAt: 20 }), null);
  const merged = linkChatsPullRequest(seen, ['chat-0'], { ...pr, state: 'MERGED', observedAt: 30 });
  assert.equal(merged?.['chat-0']?.pullRequests?.[0]?.observedAt, 30);
  assert.equal(loadStored(merged ?? {})['chat-0']?.pullRequests?.[0]?.observedAt, 30);
});
