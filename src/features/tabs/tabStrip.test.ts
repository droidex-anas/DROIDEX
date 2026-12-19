import assert from 'node:assert/strict';
import test from 'node:test';
import { organized } from '../../test/chatOrganization';
import { initialState, reducer, type Action, type AppState } from '../../hooks/useStore';
import { activeTabDraft, loadTabStrip, saveTabStrip } from './tabStorage';
import { chatsOnScreen, isChatInView, livePage, tabPage, type TabPage } from './tabStrip';
import { gridTiles } from './tileGrid';
import { withLocalStorageMap } from '../../test/localStorage';
import { isDesignChat } from '../../lib/chatMetadata';
import { sessionIsUnread } from '../../lib/sessions';
import type { SessionSummary } from '@droidex/protocol';

function session(appSessionId: string, cwd = '/workspace'): SessionSummary {
  return {
    appSessionId,
    providerSessionId: `provider-${appSessionId}`,
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: appSessionId,
    goal: appSessionId,
    cwd,
    autonomy: 'low',
    phase: 'paused',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 1,
  };
}

function withChats(...ids: string[]): AppState {
  return reduce(
    { ...initialState, mainView: 'session', activeAppSessionId: null },
    { type: 'SESSION_LIST', sessions: ids.map((id) => session(id)), earlierSessionsByCwd: {} },
    { type: 'SET_ACTIVE_SESSION', id: ids[0] },
  );
}

function reduce(state: AppState, ...actions: Action[]): AppState {
  return actions.reduce(reducer, state);
}

// A split tab reads as its tiles down each column, left to right, with the
// focused one starred: `a*|b`.
function pageLabel(page: TabPage): string {
  if (page.kind === 'chat') return page.appSessionId;
  if (page.kind !== 'tiles') return page.kind;
  return gridTiles(page.grid)
    .map((tile) => pageLabel(tile.page) + (tile.id === page.grid.focusedTileId ? '*' : ''))
    .join('|');
}

// What each tab shows, in strip order, with the active one marked.
function strip(state: AppState): string[] {
  const live = livePage(state);
  return state.tabStrip.tabs.map((tab) => {
    const label = pageLabel(tabPage(state.tabStrip, tab, live));
    return tab.id === state.tabStrip.activeTabId ? `[${label}]` : label;
  });
}

function tileIdShowing(state: AppState, label: string): string {
  const page = livePage(state);
  assert.ok(page.kind === 'tiles');
  const tile = gridTiles(page.grid).find((entry) => pageLabel(entry.page) === label);
  assert.ok(tile);
  return tile.id;
}

function splitWith(appSessionId: string | null): Action {
  return { type: 'SPLIT_TILE', targetTileId: null, edge: 'right', appSessionId };
}

// What the composer dispatches once a send holding `holdId` is ready to create.
function registerCompose(holdId: string, clientRef: string): Action {
  return {
    type: 'SET_PENDING_COMPOSE',
    clientRef,
    text: 'hi',
    skills: [],
    files: [],
    originHoldId: holdId,
  };
}

// A send from the focused place that is ready at once.
function send(clientRef: string): Action[] {
  return [
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: clientRef },
    registerCompose(clientRef, clientRef),
    { type: 'RELEASE_COMPOSE_ORIGIN', holdId: clientRef },
  ];
}

function tabIdShowing(state: AppState, label: string): string {
  const index = strip(state).findIndex((entry) => entry.replace(/[[\]]/g, '') === label);
  return state.tabStrip.tabs[index].id;
}

test('a tab keeps the page it was left on and shows it again when entered', () => {
  const opened = reduce(withChats('a', 'b'), {
    type: 'OPEN_TAB',
    page: { kind: 'chat', appSessionId: 'b' },
  });
  assert.deepEqual(strip(opened), ['a', '[b]']);
  assert.equal(opened.activeAppSessionId, 'b');

  const browsed = reduce(opened, { type: 'OPEN_AUTOMATIONS' });
  assert.deepEqual(strip(browsed), ['a', '[automations]']);

  const back = reduce(browsed, { type: 'ACTIVATE_TAB', tabId: tabIdShowing(browsed, 'a') });
  assert.deepEqual(strip(back), ['[a]', 'automations']);
  assert.equal(back.mainView, 'session');
  assert.equal(back.activeAppSessionId, 'a');
});

test('opening a chat or view that another tab shows focuses that tab', () => {
  const state = reduce(
    withChats('a', 'b'),
    { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'b' } },
    { type: 'OPEN_TAB', page: { kind: 'automations' } },
  );
  assert.deepEqual(strip(state), ['a', 'b', '[automations]']);

  const selected = reduce(state, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  assert.deepEqual(strip(selected), ['[a]', 'b', 'automations']);

  const viewed = reduce(selected, { type: 'OPEN_AUTOMATIONS' });
  assert.deepEqual(strip(viewed), ['a', 'b', '[automations]']);
  assert.equal(viewed.mainView, 'automations');
});

test('closing the active tab shows its neighbor, and reopening restores it in place', () => {
  const state = reduce(
    withChats('a', 'b', 'c'),
    { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'b' } },
    { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'c' } },
    { type: 'SET_ACTIVE_SESSION', id: 'b' },
  );
  assert.deepEqual(strip(state), ['a', '[b]', 'c']);

  const closed = reduce(state, { type: 'CLOSE_TAB', tabId: state.tabStrip.activeTabId });
  assert.deepEqual(strip(closed), ['a', '[c]']);
  assert.equal(closed.activeAppSessionId, 'c');

  const reopened = reduce(closed, { type: 'REOPEN_CLOSED_TAB' });
  assert.deepEqual(strip(reopened), ['a', '[b]', 'c']);
  assert.equal(reopened.activeAppSessionId, 'b');
});

test('a reopened split tab comes back without a chat opened elsewhere since it closed', () => {
  const state = reduce(
    withChats('a', 'b', 'c'),
    { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'b' } },
    splitWith('c'),
  );
  const closed = reduce(state, { type: 'CLOSE_TAB', tabId: state.tabStrip.activeTabId });
  assert.deepEqual(strip(closed), ['[a]']);
  assert.deepEqual(strip(reduce(closed, { type: 'REOPEN_CLOSED_TAB' })), ['a', '[b|c*]']);

  const moved = reduce(closed, { type: 'SET_ACTIVE_SESSION', id: 'c' });
  const reopened = reduce(moved, { type: 'REOPEN_CLOSED_TAB' });
  assert.deepEqual(strip(reopened), ['c', '[b]']);
  assert.equal(reopened.activeAppSessionId, 'b');
});

test('closing the last tab leaves a new chat in the same workspace', () => {
  const state = withChats('a');
  const closed = reduce(state, { type: 'CLOSE_TAB', tabId: state.tabStrip.activeTabId });
  assert.deepEqual(strip(closed), ['[new-chat]']);
  assert.equal(closed.activeAppSessionId, null);
  assert.equal(closed.draftChat?.cwd, '/workspace');
  assert.deepEqual(closed.tabStrip.closedTabs, [
    { page: { kind: 'chat', appSessionId: 'a' }, index: 0 },
  ]);
});

test('a chat sent from a tab the user has left opens in that tab', () => {
  const sending = reduce(
    withChats('a'),
    { type: 'OPEN_NEW_TAB', product: 'chat' },
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: 'h1' },
  );
  const sendingTabId = sending.tabStrip.activeTabId;
  // The user leaves while the folder is prepared, before the compose registers.
  const created = reduce(
    sending,
    { type: 'ACTIVATE_TAB', tabId: tabIdShowing(sending, 'a') },
    registerCompose('h1', 'c1'),
    { type: 'SESSION_CREATED', clientRef: 'c1', session: session('n') },
  );
  assert.deepEqual(strip(created), ['[a]', 'n']);
  assert.equal(created.activeAppSessionId, 'a');

  const back = reduce(created, { type: 'ACTIVATE_TAB', tabId: sendingTabId });
  assert.equal(back.activeAppSessionId, 'n');
});

test('archiving the chat a tab shows closes that tab for good', () => {
  const state = reduce(withChats('a', 'b'), {
    type: 'OPEN_TAB',
    page: { kind: 'chat', appSessionId: 'b' },
  });
  const archived = reduce(state, organized(state, 'b', { archivedAt: 1 }));
  assert.deepEqual(strip(archived), ['[a]']);
  assert.equal(archived.activeAppSessionId, 'a');
  assert.deepEqual(archived.tabStrip.closedTabs, []);

  const last = reduce(archived, organized(archived, 'a', { archivedAt: 1 }));
  assert.deepEqual(strip(last), ['[new-chat]']);
  assert.equal(last.draftChat?.cwd, '/workspace');
});

test('a deleted chat leaves the tabs and the reopen list', () => {
  const state = reduce(
    withChats('a', 'b', 'c'),
    { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'b' } },
    { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'c' } },
  );
  const closedC = reduce(state, { type: 'CLOSE_TAB', tabId: tabIdShowing(state, 'c') });
  const deleted = reduce(closedC, {
    type: 'chats.organization',
    imported: true,
    chats: { a: { deletedAt: 1 }, c: { deletedAt: 1 } },
  });
  assert.deepEqual(strip(deleted), ['[b]']);
  assert.deepEqual(deleted.tabStrip.closedTabs, []);
});

test('a restored tab closes once neither the snapshot nor the session list knows its chat', () => {
  const launched = withChats('a');
  const restored: AppState = {
    ...launched,
    tabStrip: {
      ...launched.tabStrip,
      tabs: [
        ...launched.tabStrip.tabs,
        { id: 'older', page: { kind: 'chat', appSessionId: 'old' }, tileId: 'older-tile' },
        { id: 'unknown', page: { kind: 'chat', appSessionId: 'gone' }, tileId: 'unknown-tile' },
      ],
    },
  };
  const listed = reduce(restored, {
    type: 'SESSION_LIST',
    sessions: [session('a'), session('old')],
    earlierSessionsByCwd: {},
  });
  assert.deepEqual(strip(listed), ['[a]', 'old']);
});

test('splitting a chat into a tab moves it there, focused, beside the chat shown', () => {
  const opened = reduce(withChats('a', 'b'), {
    type: 'OPEN_TAB',
    page: { kind: 'chat', appSessionId: 'b' },
  });
  const back = reduce(opened, { type: 'ACTIVATE_TAB', tabId: tabIdShowing(opened, 'a') });
  assert.deepEqual(strip(back), ['[a]', 'b']);

  const split = reduce(back, splitWith('b'));
  assert.deepEqual(strip(split), ['[a|b*]']);
  assert.equal(split.activeAppSessionId, 'b');
});

test('a chat in a tile beside the focused one reads as seen while it changes', () => {
  const split = reduce(withChats('a', 'b'), splitWith('b'));
  const finished = reduce(split, {
    type: 'SESSION_UPDATED',
    session: { ...session('a'), updatedAt: Date.now() + 60_000 },
  });
  assert.equal(finished.activeAppSessionId, 'b');
  assert.ok(!sessionIsUnread(finished.sessions.a, 'b', finished.sessionLastSeen.a));
});

test('full-content views hide every chat and returning restores tile visibility', () => {
  const split = reduce(withChats('a', 'b'), splitWith('b'));
  assert.deepEqual(chatsOnScreen(split), ['b', 'a']);
  for (const type of ['OPEN_AUTOMATIONS', 'OPEN_PULL_REQUESTS'] as const) {
    const viewed = reduce(split, { type });
    assert.equal(viewed.activeAppSessionId, 'b');
    assert.deepEqual(chatsOnScreen(viewed), []);
    assert.deepEqual(chatsOnScreen({ ...split, mainView: viewed.mainView }), []);
    assert.equal(isChatInView(viewed, 'a'), false);
    assert.equal(isChatInView(viewed, 'b'), false);
    const back = reduce(viewed, { type: 'ACTIVATE_TAB', tabId: split.tabStrip.activeTabId });
    assert.deepEqual(chatsOnScreen(back), ['b', 'a']);
  }
});

test('choosing a chat focuses the tile showing it, or replaces the focused tile', () => {
  const split = reduce(withChats('a', 'b', 'c'), splitWith('b'));

  const focused = reduce(split, { type: 'SET_ACTIVE_SESSION', id: 'a' });
  assert.deepEqual(strip(focused), ['[a*|b]']);
  assert.equal(focused.activeAppSessionId, 'a');

  const replaced = reduce(focused, { type: 'SET_ACTIVE_SESSION', id: 'c' });
  assert.deepEqual(strip(replaced), ['[c*|b]']);

  const clicked = reduce(replaced, { type: 'FOCUS_TILE', tileId: tileIdShowing(replaced, 'b') });
  assert.deepEqual(strip(clicked), ['[c|b*]']);
  assert.equal(clicked.activeAppSessionId, 'b');
});

test('a chat dropped on a place shows there and leaves the tab that showed it', () => {
  const opened = reduce(withChats('a', 'b', 'c'), {
    type: 'OPEN_TAB',
    page: { kind: 'chat', appSessionId: 'c' },
  });
  const back = reduce(opened, { type: 'ACTIVATE_TAB', tabId: tabIdShowing(opened, 'a') });
  assert.deepEqual(strip(back), ['[a]', 'c']);

  const onPage = reduce(back, { type: 'DROP_CHAT', tileId: null, appSessionId: 'c' });
  assert.deepEqual(strip(onPage), ['[c]']);

  const split = reduce(back, splitWith('b'));
  const onTile = reduce(split, {
    type: 'DROP_CHAT',
    tileId: tileIdShowing(split, 'a'),
    appSessionId: 'c',
  });
  assert.deepEqual(strip(onTile), ['[c*|b]']);
  assert.equal(onTile.activeAppSessionId, 'c');
});

test('a design never shares a tab: no split takes it in or splits it, and tiles open it in a tab', () => {
  const chats = reduce(withChats('a', 'b', 'd'), { type: 'MARK_DESIGN_CHAT', appSessionId: 'd' });
  assert.deepEqual(strip(reduce(chats, splitWith('d'))), ['[a]']);

  const onDesign = reduce(chats, { type: 'SET_ACTIVE_SESSION', id: 'd' });
  assert.deepEqual(strip(reduce(onDesign, splitWith('b'))), ['[d]']);
  assert.deepEqual(strip(reduce(onDesign, splitWith(null))), ['[d]']);

  const chosen = reduce(chats, splitWith('b'), { type: 'SET_ACTIVE_SESSION', id: 'd' });
  assert.deepEqual(strip(chosen), ['a|b*', '[d]']);
});

test('entering Design from a split tab drafts it in a tab of its own, where its chat opens', () => {
  const split = reduce(withChats('a'), splitWith(null));
  const design = reduce(split, { type: 'SET_PRODUCT_MODE', mode: 'design' });
  assert.deepEqual(strip(design), ['a|new-chat*', '[new-chat]']);
  assert.deepEqual(design.draftChat?.canvas, { canvasId: null });

  const created = reduce(
    design,
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: 'ref-d' },
    { ...registerCompose('ref-d', 'ref-d'), canvas: design.draftChat?.canvas },
    { type: 'SESSION_CREATED', clientRef: 'ref-d', session: session('d') },
  );
  assert.deepEqual(strip(created), ['a|new-chat*', '[d]']);
  assert.equal(created.activeAppSessionId, 'd');
  assert.ok(isDesignChat(created.chatMetadata.d));
});

test('promoting a tiled chat to Design gives it a dedicated tab that survives reload', () => {
  for (const background of [false, true]) {
    const appSessionId = background ? 'b' : 'a';
    const split = reduce(withChats('a', 'b'), splitWith('b'));
    const originalTabId = split.tabStrip.activeTabId;
    const otherChat = appSessionId === 'a' ? 'b' : 'a';
    const survivingTileId = tileIdShowing(split, otherChat);
    const beforePromotion = background
      ? reduce(split, { type: 'OPEN_NEW_TAB', product: 'chat' })
      : split;
    const promoted = reduce(
      beforePromotion,
      { type: 'MARK_DESIGN_CHAT', appSessionId },
      { type: 'SET_ACTIVE_SESSION', id: appSessionId },
    );
    assert.deepEqual(strip(promoted), [
      otherChat,
      ...(background ? ['new-chat'] : []),
      `[${appSessionId}]`,
    ]);
    assert.equal(promoted.tabStrip.tabs[0].id, originalTabId);
    assert.equal(promoted.tabStrip.tabs[0].tileId, survivingTileId);
    assert.equal(promoted.activeAppSessionId, appSessionId);
    withLocalStorageMap({}, () => {
      saveTabStrip(promoted);
      const restored = loadTabStrip();
      assert.deepEqual(
        restored.tabs.map((tab) => tab.page),
        [
          { kind: 'chat', appSessionId: otherChat },
          ...(background
            ? [{ kind: 'new-chat', draft: { cwd: '/workspace', executionMode: 'worktree' } }]
            : []),
          { kind: 'chat', appSessionId },
        ],
      );
      assert.equal(restored.activeTabId, promoted.tabStrip.activeTabId);
    });
  }
});

test('a split tab holds one new chat, and a chat sent from it opens in its tile', () => {
  const split = reduce(withChats('a'), splitWith(null));
  assert.deepEqual(strip(split), ['[a|new-chat*]']);
  assert.equal(split.activeAppSessionId, null);
  assert.equal(split.draftChat?.cwd, '/workspace');

  const again = reduce(
    split,
    { type: 'FOCUS_TILE', tileId: tileIdShowing(split, 'a') },
    splitWith(null),
  );
  assert.deepEqual(strip(again), ['[a|new-chat*]']);

  const created = reduce(again, ...send('c1'), {
    type: 'SESSION_CREATED',
    clientRef: 'c1',
    session: session('n'),
  });
  assert.deepEqual(strip(created), ['[a|n*]']);
  assert.equal(created.activeAppSessionId, 'n');

  // The user moves to another tile before the create lands.
  const left = reduce(
    again,
    ...send('c2'),
    { type: 'FOCUS_TILE', tileId: tileIdShowing(again, 'a') },
    { type: 'SESSION_CREATED', clientRef: 'c2', session: session('m') },
  );
  assert.deepEqual(strip(left), ['[a*|m]']);
  assert.equal(left.activeAppSessionId, 'a');
});

test('a chat sent from a tile opens nowhere once the tile is gone or shows another chat', () => {
  const sent = reduce(withChats('a', 'b'), splitWith(null), ...send('c1'));
  const created: Action = { type: 'SESSION_CREATED', clientRef: 'c1', session: session('n') };

  const closed = reduce(
    sent,
    { type: 'CLOSE_TILE', tileId: tileIdShowing(sent, 'new-chat') },
    created,
  );
  assert.deepEqual(strip(closed), ['[a]']);
  assert.equal(closed.activeAppSessionId, 'a');
  assert.ok(Object.hasOwn(closed.sessions, 'n'));

  // A new chat started after the tile closed is not the place it was sent from.
  const restarted = reduce(
    sent,
    { type: 'CLOSE_TILE', tileId: tileIdShowing(sent, 'new-chat') },
    { type: 'START_CHAT', cwd: '/other', executionMode: 'local' },
    created,
  );
  assert.deepEqual(strip(restarted), ['[new-chat]']);
  assert.equal(restarted.activeAppSessionId, null);
  assert.equal(restarted.draftChat?.cwd, '/other');

  // Closed down to the tile and split again, the tab still knows which tile it is.
  const resplit = reduce(
    sent,
    { type: 'CLOSE_TILE', tileId: tileIdShowing(sent, 'a') },
    splitWith('a'),
  );
  const resplitRestarted = reduce(
    resplit,
    { type: 'CLOSE_TILE', tileId: tileIdShowing(resplit, 'new-chat') },
    { type: 'START_CHAT', cwd: '/other', executionMode: 'local' },
    created,
  );
  assert.deepEqual(strip(resplitRestarted), ['[new-chat]']);
  assert.equal(resplitRestarted.activeAppSessionId, null);
  assert.equal(resplitRestarted.draftChat?.cwd, '/other');

  const replaced = reduce(sent, { type: 'SET_ACTIVE_SESSION', id: 'b' }, created);
  assert.deepEqual(strip(replaced), ['[a|b*]']);
  assert.equal(replaced.activeAppSessionId, 'b');

  const mission: Action = {
    type: 'SESSION_CREATED',
    clientRef: 'c1',
    session: { ...session('m'), sessionPurpose: 'mission-control' },
  };
  const missionReplaced = reduce(sent, { type: 'SET_ACTIVE_SESSION', id: 'b' }, mission);
  assert.deepEqual(strip(missionReplaced), ['[a|b*]']);
  assert.equal(missionReplaced.activeAppSessionId, 'b');

  // The tab closed down to the tile is still the place the chat was sent from,
  // until it shows another chat.
  const narrowed = reduce(sent, { type: 'CLOSE_TILE', tileId: tileIdShowing(sent, 'a') }, created);
  assert.deepEqual(strip(narrowed), ['[n]']);
  assert.equal(narrowed.activeAppSessionId, 'n');
  const narrowedReplaced = reduce(
    sent,
    { type: 'CLOSE_TILE', tileId: tileIdShowing(sent, 'a') },
    { type: 'SET_ACTIVE_SESSION', id: 'b' },
    created,
  );
  assert.deepEqual(strip(narrowedReplaced), ['[b]']);
  assert.equal(narrowedReplaced.activeAppSessionId, 'b');
});

test('a chat sent from a tab that now shows another chat opens nowhere', () => {
  const sent = reduce(
    withChats('a', 'b'),
    { type: 'OPEN_NEW_TAB', product: 'chat' },
    ...send('c1'),
  );
  const created = reduce(
    sent,
    { type: 'SET_ACTIVE_SESSION', id: 'b' },
    {
      type: 'SESSION_CREATED',
      clientRef: 'c1',
      session: session('n'),
    },
  );
  assert.deepEqual(strip(created), ['a', '[b]']);
  assert.equal(created.activeAppSessionId, 'b');
  assert.ok(Object.hasOwn(created.sessions, 'n'));
});

test('a chat still preparing when its tile closes opens nowhere', () => {
  const held = reduce(withChats('a'), splitWith(null), {
    type: 'HOLD_COMPOSE_ORIGIN',
    holdId: 'h1',
  });
  const register = (state: AppState): AppState =>
    reduce(
      state,
      registerCompose('h1', 'c1'),
      { type: 'RELEASE_COMPOSE_ORIGIN', holdId: 'h1' },
      { type: 'SESSION_CREATED', clientRef: 'c1', session: session('n') },
    );

  const restarted = register(
    reduce(
      held,
      { type: 'CLOSE_TILE', tileId: tileIdShowing(held, 'new-chat') },
      { type: 'START_CHAT', cwd: '/other', executionMode: 'local' },
    ),
  );
  assert.deepEqual(strip(restarted), ['[new-chat]']);
  assert.equal(restarted.draftChat?.cwd, '/other');
  assert.deepEqual(restarted.heldComposeOrigins, {});

  const narrowed = register(reduce(held, { type: 'CLOSE_TILE', tileId: tileIdShowing(held, 'a') }));
  assert.deepEqual(strip(narrowed), ['[n]']);
});

test('closing a tile focuses its neighbor, and the last tile is the tab page again', () => {
  const split = reduce(withChats('a', 'b', 'c'), splitWith('b'), {
    type: 'SPLIT_TILE',
    targetTileId: null,
    edge: 'bottom',
    appSessionId: 'c',
  });
  assert.deepEqual(strip(split), ['[a|b|c*]']);

  const closed = reduce(split, { type: 'CLOSE_TILE', tileId: tileIdShowing(split, 'c') });
  assert.deepEqual(strip(closed), ['[a|b*]']);
  assert.equal(closed.activeAppSessionId, 'b');

  const single = reduce(closed, { type: 'CLOSE_TILE', tileId: tileIdShowing(closed, 'b') });
  assert.deepEqual(strip(single), ['[a]']);
  assert.equal(single.activeAppSessionId, 'a');
});

test('a focused tile closes when the session list no longer has its chat', () => {
  const listWithout = (gone: string): Action => ({
    type: 'SESSION_LIST',
    sessions: ['a', 'b', 'c'].filter((id) => id !== gone).map((id) => session(id)),
    earlierSessionsByCwd: {},
  });
  const besideDraft = reduce(withChats('a', 'b', 'c'), splitWith(null));
  const focusedA = reduce(besideDraft, {
    type: 'FOCUS_TILE',
    tileId: tileIdShowing(besideDraft, 'a'),
  });
  assert.deepEqual(strip(focusedA), ['[a*|new-chat]']);
  const draftLeft = reduce(focusedA, listWithout('a'));
  assert.deepEqual(strip(draftLeft), ['[new-chat]']);
  assert.equal(draftLeft.activeAppSessionId, null);

  const besideChat = reduce(withChats('a', 'b', 'c'), splitWith('b'), {
    type: 'SPLIT_TILE',
    targetTileId: null,
    edge: 'bottom',
    appSessionId: 'c',
  });
  assert.deepEqual(strip(besideChat), ['[a|b|c*]']);
  const chatsLeft = reduce(besideChat, listWithout('c'));
  assert.deepEqual(strip(chatsLeft), ['[a|b*]']);
  assert.equal(chatsLeft.activeAppSessionId, 'b');
});

test('a split tab keeps its tiles when a view opens, and loses an archived chat', () => {
  const split = reduce(withChats('a', 'b'), splitWith('b'));

  const viewed = reduce(split, { type: 'OPEN_AUTOMATIONS' });
  assert.deepEqual(strip(viewed), ['a|b*', '[automations]']);
  const back = reduce(viewed, { type: 'ACTIVATE_TAB', tabId: viewed.tabStrip.tabs[0].id });
  assert.deepEqual(strip(back), ['[a|b*]', 'automations']);
  assert.equal(back.activeAppSessionId, 'b');

  const archived = reduce(back, organized(back, 'b', { archivedAt: 1 }));
  assert.deepEqual(strip(archived), ['[a]', 'automations']);
  assert.equal(archived.activeAppSessionId, 'a');
});

test('stored tabs load with the live page and without invalid or duplicate entries', () => {
  withLocalStorageMap({}, () => {
    const draft = { cwd: '/w', executionMode: 'local' } as const;
    saveTabStrip({
      mainView: 'session',
      activeAppSessionId: null,
      draftChat: draft,
      tabStrip: {
        tabs: [
          { id: 't1', page: { kind: 'chat', appSessionId: 'a' }, tileId: 'u1' },
          { id: 't2', page: { kind: 'chat', appSessionId: 'a' }, tileId: 'u2' },
          { id: 't3', page: { kind: 'unknown' } as never, tileId: 'u3' },
          { id: 't4', page: { kind: 'pull-requests' }, tileId: 'u4' },
          { id: 't5', page: { kind: 'automations' }, tileId: 'u5' },
          { id: 't6', page: { kind: 'automations' }, tileId: 'u6' },
          { id: 't1', page: { kind: 'chat', appSessionId: 'b' }, tileId: 'u7' },
        ],
        activeTabId: 't4',
        closedTabs: [{ page: { kind: 'pull-requests' }, index: 0 }],
      },
    });
    const loaded = loadTabStrip();
    assert.deepEqual(
      loaded.tabs.map((tab) => ({ id: tab.id, page: tab.page })),
      [
        { id: 't1', page: { kind: 'chat', appSessionId: 'a' } },
        { id: 't4', page: { kind: 'new-chat', draft } },
        { id: 't5', page: { kind: 'automations' } },
      ],
    );
    assert.equal(loaded.activeTabId, 't4');
    assert.deepEqual(loaded.closedTabs, []);
    assert.deepEqual(activeTabDraft(loaded), draft);
  });
});

test('a stored split tab loads whole, without a chat an earlier tab shows', () => {
  const data = new Map<string, string>();
  withLocalStorageMap(data, () => {
    const state = reduce(
      withChats('a', 'b', 'c'),
      { type: 'OPEN_TAB', page: { kind: 'chat', appSessionId: 'b' } },
      splitWith('c'),
    );
    assert.deepEqual(strip(state), ['a', '[b|c*]']);
    saveTabStrip(state);
    const live = livePage(state);
    assert.deepEqual(
      loadTabStrip().tabs.map((tab) => tab.page),
      state.tabStrip.tabs.map((tab) => tabPage(state.tabStrip, tab, live)),
    );

    const [key, saved] = [...data.entries()][0];
    const stored = JSON.parse(saved) as {
      tabs: {
        page: {
          grid: {
            columns: { tiles: { id: string; page: object }[] }[];
            focusedTileId: string;
          };
        };
      }[];
    };
    const survivingTileId = stored.tabs[1].page.grid.columns[1].tiles[0].id;
    stored.tabs[1].page.grid.columns[0].tiles[0].page = { kind: 'chat', appSessionId: 'a' };
    data.set(key, JSON.stringify(stored));
    const collapsed = loadTabStrip().tabs[1];
    assert.deepEqual(collapsed.page, { kind: 'chat', appSessionId: 'c' });
    assert.equal(collapsed.tileId, survivingTileId);

    stored.tabs[1].page.grid.focusedTileId = 'missing';
    data.set(key, JSON.stringify(stored));
    assert.equal(loadTabStrip().tabs.length, 1);
  });
});

test('leaving a split tab records every visible chat in inactive recency', () => {
  const withOtherTab = reduce(withChats('a', 'b', 'c'), {
    type: 'OPEN_TAB',
    page: { kind: 'chat', appSessionId: 'c' },
  });
  const firstTabId = tabIdShowing(withOtherTab, 'a');
  const secondTabId = tabIdShowing(withOtherTab, 'c');
  const split = reduce(
    reduce(withOtherTab, { type: 'ACTIVATE_TAB', tabId: firstTabId }),
    splitWith('b'),
  );
  assert.deepEqual(chatsOnScreen(split), ['b', 'a']);
  assert.equal(split.inactiveTranscriptOrder.includes('a'), false);

  const left = reduce(split, { type: 'ACTIVATE_TAB', tabId: secondTabId });

  assert.deepEqual(left.inactiveTranscriptOrder.slice(0, 2), ['b', 'a']);
});

test('an expanded browser does not count the floating side chat it covers as visible', () => {
  const visible = reduce(withChats('source', 'side'), {
    type: 'SET_ACTIVE_SESSION',
    id: 'source',
  });
  const state: AppState = {
    ...visible,
    sideChats: {
      source: {
        placement: 'floating',
        view: { kind: 'current' },
      },
    },
    sessions: {
      ...visible.sessions,
      side: {
        ...session('side'),
        lineage: { kind: 'side', sourceAppSessionId: 'source', forkedAt: 500 },
      },
    },
    expandedUtilityPaneAppSessionId: 'source',
    utilityPanels: {
      source: {
        open: true,
        activeTabId: 'browser-tab',
        tabs: [{ id: 'browser-tab', tool: 'browser', label: 'Browser' }],
      },
    },
  };

  assert.equal(isChatInView(state, 'side'), false);
  assert.equal(isChatInView({ ...state, expandedUtilityPaneAppSessionId: null }, 'side'), true);
});

test('closing a visible tile records its chat in inactive recency', () => {
  const split = reduce(withChats('a', 'b'), splitWith('b'));
  assert.deepEqual(chatsOnScreen(split), ['b', 'a']);

  const closed = reduce(split, { type: 'CLOSE_TILE', tileId: tileIdShowing(split, 'a') });

  assert.equal(closed.inactiveTranscriptOrder[0], 'a');
});
