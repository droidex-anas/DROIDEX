import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer, type Action, type AppState } from '../../hooks/useStore';
import { chatsOnScreen, livePage, tabPage, type TabPage } from './tabStrip';
import { gridTiles } from './tileGrid';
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
    { type: 'SESSION_LIST', sessions: ids.map((id) => session(id)) },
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
