import test from 'node:test';
import assert from 'node:assert/strict';
import { sidePanelSession } from '../components/files/sidePanelSession';
import { sessionSummary } from '../test/sessionSummary';
import { initialState, reducer, type AppState } from './useStore';

const open: AppState = {
  ...initialState,
  activeAppSessionId: 'behind',
  sessions: { behind: sessionSummary('behind') },
  sessionOrder: ['behind'],
};
const covered = reducer(open, { type: 'CHATS_COVERED', covered: true, at: 2_000 });

test("nothing opens in the side panel of a chat behind the Bot's", (t) => {
  // The app's own window, not one embedded in another page.
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  assert.equal(sidePanelSession(open), 'behind');
  assert.equal(sidePanelSession(covered), null);
});
