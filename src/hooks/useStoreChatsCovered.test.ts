import test from 'node:test';
import assert from 'node:assert/strict';
import { sidePanelSession } from '../components/files/sidePanelSession';
import { sessionIsUnread } from '../lib/sessions';
import { sessionSummary } from '../test/sessionSummary';
import { initialState, reducer, type Action, type AppState } from './useStore';

const chat = (appSessionId: string, updatedAt: number) =>
  sessionSummary(appSessionId, { phase: 'completed', streaming: false, updatedAt });

const unread = (state: AppState) =>
  sessionIsUnread(state.sessions.behind, null, state.sessionLastSeen.behind);

const open: AppState = {
  ...initialState,
  activeAppSessionId: 'behind',
  sessions: { behind: chat('behind', 1_500), other: chat('other', 1_000) },
  sessionOrder: ['behind', 'other'],
  sessionLastSeen: { behind: 1_000, other: 1_000 },
};
const covered = reducer(open, { type: 'CHATS_COVERED', covered: true, at: 2_000 });
const replied = reducer(covered, { type: 'SESSION_UPDATED', session: chat('behind', 3_000) });

test("a reply behind the Bot's chat stays unread until its chat is opened", () => {
  assert.equal(unread(covered), false);
  assert.equal(unread(replied), true);

  const elsewhere: Action[] = [
    { type: 'SET_ACTIVE_SESSION', id: 'other' },
    { type: 'START_CHAT', cwd: '/tmp', executionMode: 'local' },
  ];
  for (const action of elsewhere) {
    const left = reducer(reducer(replied, action), {
      type: 'CHATS_COVERED',
      covered: false,
      at: 4_000,
    });
    assert.equal(unread(left), true, action.type);
  }
  const opened = reducer(replied, { type: 'SET_ACTIVE_SESSION', id: 'behind' });
  assert.equal(unread(opened), false);
  assert.equal(opened.unreadMark?.lastSeenAt, 2_000);
});

test("opening the Bot's chat over the Library leaves the chat behind both read", () => {
  const library = reducer(open, { type: 'OPEN_LIBRARY' });
  assert.equal(
    unread(reducer(library, { type: 'CHATS_COVERED', covered: true, at: 2_000 })),
    false,
  );
});

test("a reply behind the Bot's chat is read once that chat is back in sight", () => {
  const back = reducer(replied, { type: 'CHATS_COVERED', covered: false, at: 4_000 });
  assert.equal(unread(back), false);
});

test("nothing opens in the side panel of a chat behind the Bot's", (t) => {
  // The app's own window, not one embedded in another page.
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  assert.equal(sidePanelSession(open), 'behind');
  assert.equal(sidePanelSession(covered), null);
});
