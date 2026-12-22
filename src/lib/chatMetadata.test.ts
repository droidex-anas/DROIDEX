import assert from 'node:assert/strict';
import test from 'node:test';
import { withLocalStorageMap } from '../test/localStorage';
import {
  archivedChats,
  chatDisplayTitle,
  draftChatTitle,
  forkNumbers,
  loadChatMetadata,
  linkChatsPullRequest,
  MAX_CHAT_PULL_REQUESTS,
  pinnedChats,
  pullRequestMatchesQuery,
  saveChatMetadata,
  type ChatMetadataMap,
} from './chatMetadata';
import { sessionSummary } from '../test/sessionSummary';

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

const makeSession = (appSessionId: string, updatedAt = 1_000, title = appSessionId) =>
  sessionSummary(appSessionId, {
    title,
    autonomy: 'off',
    phase: 'completed',
    createdAt: updatedAt,
    updatedAt,
  });

test('chatDisplayTitle prefers the override and humanizes commands and markdown for display only', () => {
  const session = makeSession('s1', 1_000, 'Generated title');
  assert.equal(chatDisplayTitle(session, undefined), 'Generated title');
  assert.equal(chatDisplayTitle(session, {}), 'Generated title');
  assert.equal(chatDisplayTitle(session, { displayTitle: 'My name' }), 'My name');
  assert.equal(
    chatDisplayTitle(makeSession('s4', 1_000, '/review'), { displayTitle: '/review' }),
    'Review',
  );

  // The CLI titles skill invocations by the raw command ("/review src"); the
  // sidebar shows the command as a name. Display-only: the stored title is
  // never rewritten, so the original string is always recoverable.
  const cases: Array<[stored: string, shown: string]> = [
    ['/review src/lib', 'Review: src/lib'],
    ['/btw side conversation (hidden)', 'Btw: side conversation (hidden)'],
    ['/ review', 'Review'],
    // Not bare commands: paths and ordinary titles pass through verbatim.
    ['/already/a/path', '/already/a/path'],
    ['see /review later', 'see /review later'],
    // Markdown titles show their rendered prose.
    ['### HI', 'HI'],
    ['**Fix** the `login` flow', 'Fix the login flow'],
    ['see [docs](https://example.com/a?b=1) now', 'see docs now'],
    // Underscores survive so snake_case names stay whole, and a title that is
    // nothing but syntax falls back to the raw string instead of an empty row.
    ['fix_login_flow', 'fix_login_flow'],
    ['#### ', '#### '],
  ];
  for (const [stored, shown] of cases) {
    assert.equal(chatDisplayTitle(makeSession('s', 1_000, stored), undefined), shown, stored);
  }
});

test('draftChatTitle names a chat from its first sentence without cutting a word', () => {
  const cases: Array<[message: string, title: string]> = [
    ['Fix the login bug.', 'Fix the login bug'],
    ['Why does the build fail? It started this morning.', 'Why does the build fail?'],
    ['\n\n  Rename the   sidebar rows\nand add tests', 'Rename the sidebar rows'],
    [
      'Refactor the sidecar session registry so titles survive restarts',
      'Refactor the sidecar session registry so titles',
    ],
    ['Replace config.json, then restart', 'Replace config.json, then restart'],
    ['1. Fix the login bug', 'Fix the login bug'],
    ['   1. Fix the login bug', 'Fix the login bug'],
    ['# Fix the **login** issue.', 'Fix the login issue'],
    ['```\nFix the crash in the session registry\n```', 'Fix the crash in the session registry'],
    ['a'.repeat(60), 'a'.repeat(48)],
    ['   \n ', ''],
  ];
  for (const [message, title] of cases) {
    assert.equal(draftChatTitle(message), title, message);
  }
});

test('forkNumbers numbers the forks of each source chat in the order they were made', () => {
  const fork = (id: string, sourceAppSessionId: string, forkedAt: number) =>
    sessionSummary(id, { lineage: { kind: 'fork', sourceAppSessionId, forkedAt } });
  const numbers = forkNumbers(
    {
      lead: makeSession('lead'),
      latest: fork('latest', 'lead', 40),
      renamed: fork('renamed', 'lead', 30),
      first: fork('first', 'lead', 10),
      other: fork('other', 'second-lead', 20),
      side: sessionSummary('side', {
        lineage: { kind: 'side', sourceAppSessionId: 'lead', forkedAt: 5 },
      }),
    },
    { renamed: { displayTitle: 'Try the other auth flow' } },
  );
  assert.deepEqual(Object.fromEntries(numbers), { first: 1, latest: 3, other: 1 });
});

test('pinned and archived lists skip hidden chats; archived lists newest first', () => {
  const sessions = [makeSession('a'), makeSession('b'), makeSession('c'), makeSession('d')];
  const pinnedMetadata: ChatMetadataMap = {
    a: { pinnedAt: 100 },
    b: { pinnedAt: 200, archivedAt: 300 },
    c: { pinnedAt: 400, deletedAt: 500 },
  };
  assert.deepEqual(
    pinnedChats(sessions, pinnedMetadata).map((s) => s.appSessionId),
    ['a'],
  );

  const archivedMetadata: ChatMetadataMap = {
    a: { archivedAt: 100 },
    b: { archivedAt: 300, deletedAt: 400 },
    c: { archivedAt: 200 },
  };
  const rows = archivedChats(sessions.slice(0, 3), archivedMetadata);
  assert.deepEqual(
    rows.map((row) => row.session.appSessionId),
    ['c', 'a'],
  );
  assert.equal(rows[0].archivedAt, 200);
});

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
  // Closed by its watch and reopened before discovery looked again: the open
  // read restamps once, and agrees from then on.
  const closedBy = (lastCheckedAt: number, failed = false) => ({
    'chat-0': {
      ...(failed ? { lastError: 'gh failed' } : {}),
      appSessionId: 'chat-0',
      repoCwd: '/repo',
      prUrl: pr.url,
      prNumber: pr.number,
      enabled: false,
      status: failed ? ('error' as const) : ('stopped' as const),
      maxWakes: 5,
      wakesUsed: 0,
      prState: 'CLOSED' as const,
      lastCheckedAt,
    },
  });
  assert.equal(
    linkChatsPullRequest(seen, ['chat-0'], { ...pr, observedAt: 20 }, null, closedBy(5)),
    null,
  );
  // A failed poll read nothing, so it is no news.
  assert.equal(
    linkChatsPullRequest(seen, ['chat-0'], { ...pr, observedAt: 20 }, null, closedBy(15, true)),
    null,
  );
  const reopened = linkChatsPullRequest(
    seen,
    ['chat-0'],
    { ...pr, observedAt: 20 },
    null,
    closedBy(15),
  );
  assert.equal(reopened?.['chat-0']?.pullRequests?.[0]?.observedAt, 20);
  assert.equal(
    linkChatsPullRequest(reopened ?? {}, ['chat-0'], { ...pr, observedAt: 40 }, null, closedBy(15)),
    null,
  );
});

test('PR history and titles stay bounded at runtime and on reload, deduplicating stored links', () => {
  let map: ChatMetadataMap = {};
  for (let number = 1; number <= 20; number++) {
    map = linkChatsPullRequest(map, ['chat'], pullRequest(number, 'x'.repeat(500))) ?? map;
  }
  assert.equal(map.chat.pullRequests?.length, MAX_CHAT_PULL_REQUESTS);
  assert.equal(map.chat.pullRequests?.[0].number, 20);
  assert.equal(map.chat.pullRequests?.[0].title.length, 200);
  withLocalStorageMap({}, () => {
    saveChatMetadata(map);
    assert.deepEqual(loadChatMetadata(), map);
  });
  const matching = map.chat.pullRequests?.filter((pr) => pullRequestMatchesQuery(pr, '#19'));
  assert.deepEqual(
    matching?.map((pr) => pr.number),
    [19],
  );

  const stored = Array.from({ length: 30 }, (_, i) => pullRequest(i + 1, 'x'.repeat(500)));
  const links = loadStored({ chat: { pullRequests: [stored[0], ...stored] } }).chat.pullRequests;
  assert.equal(links?.length, MAX_CHAT_PULL_REQUESTS);
  assert.equal(links?.[0].title.length, 200);
  assert.equal(new Set(links?.map((pr) => pr.url)).size, MAX_CHAT_PULL_REQUESTS);
});

test('opening a chat can replace passive PR metadata at capacity without evicting user organization', () => {
  const pr = pullRequest(1);
  const full: ChatMetadataMap = { pinned: { pinnedAt: 1 }, hidden: { deletedAt: 2 } };
  for (let i = 0; i < 1000; i++) full[`cached-${i}`] = { pullRequests: [pr] };
  assert.equal(linkChatsPullRequest(full, ['active'], pr), null);
  const next = linkChatsPullRequest(full, ['active'], pr, 'active');
  assert.ok(next);
  assert.equal(Object.keys(next).length, 1002);
  assert.deepEqual(next.active.pullRequests, [pr]);
  assert.deepEqual(next.pinned, full.pinned);
  assert.deepEqual(next.hidden, full.hidden);
  assert.equal(next['cached-0'], undefined);
});
