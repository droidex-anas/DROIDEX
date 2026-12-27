import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer, type AppState } from './useStore';
import { sessionSummary } from '../test/sessionSummary';

const chat = (appSessionId: string) =>
  sessionSummary(appSessionId, {
    providerSessionId: `provider-${appSessionId}`,
    goal: appSessionId,
    cwd: '/workspace',
  });

function activeState(appSessionId: string): AppState {
  return {
    ...initialState,
    activeAppSessionId: appSessionId,
    rightPanelOpen: true,
    utilityPanels: {},
  };
}

const capturedChange = {
  path: 'src/app.ts',
  verb: 'edit' as const,
  ops: [{ type: 'add' as const, text: 'hello' }],
  added: 1,
  removed: 0,
};

/** Requests a Review focus on the last turn, as a transcript file click does. */
function focusReview(
  state: AppState,
  path: string | undefined,
  change?: typeof capturedChange,
): AppState {
  return reducer(state, { type: 'OPEN_REVIEW_AT', scope: 'last_turn', path, change });
}

test('an explicit session id keeps delayed tab closes and updates scoped to their origin', () => {
  let state = reducer(activeState('session-a'), {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'terminal',
    tabId: 'terminal-a',
  });
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'session-b' });
  state = reducer(state, { type: 'OPEN_UTILITY_TOOL', tool: 'terminal', tabId: 'terminal-b' });

  const updated = reducer(state, {
    type: 'UPDATE_UTILITY_TAB',
    tabId: 'terminal-a',
    appSessionId: 'session-a',
    terminalId: 'pty-a',
    cwd: '/workspace-a',
    label: 'zsh',
  });
  assert.equal(updated.utilityPanels['session-a'].tabs[0].terminalId, 'pty-a');
  assert.equal(updated.utilityPanels['session-a'].tabs[0].cwd, '/workspace-a');
  assert.equal(updated.utilityPanels['session-a'].tabs[0].label, 'zsh');
  assert.equal(updated.utilityPanels['session-b'].tabs[0].terminalId, undefined);

  const closed = reducer(state, {
    type: 'CLOSE_UTILITY_TAB',
    tabId: 'terminal-a',
    appSessionId: 'session-a',
  });
  assert.equal(closed.utilityPanels['session-a'].tabs.length, 0);
  assert.equal(closed.utilityPanels['session-b'].tabs[0].id, 'terminal-b');
});

test('a removed chat rejects late Canvas open and attachment callbacks', () => {
  let state = reducer(initialState, { type: 'SESSION_LIST', sessions: [chat('removed')] });
  state = reducer(state, { type: 'OPEN_UTILITY_TOOL', tool: 'canvas', appSessionId: 'removed' });
  state = reducer(state, {
    type: 'SET_CANVAS_ATTACHMENT',
    appSessionId: 'removed',
    canvasId: 'canvas-old',
  });
  state = reducer(state, { type: 'SESSION_CLOSED', appSessionId: 'removed' });
  assert.equal(state.utilityPanels.removed?.open, true);

  state = reducer(state, { type: 'SESSION_LIST', sessions: [] });
  assert.equal(state.utilityPanels.removed, undefined);
  assert.equal(state.canvasAttachments.removed, undefined);

  state = reducer(state, {
    type: 'BATCH',
    actions: [
      { type: 'OPEN_UTILITY_TOOL', tool: 'canvas', appSessionId: 'removed' },
      { type: 'SET_CANVAS_ATTACHMENT', appSessionId: 'removed', canvasId: 'canvas-late' },
    ],
  });
  assert.equal(state.utilityPanels.removed, undefined);
  assert.equal(state.canvasAttachments.removed, undefined);
});

test('a session switch drops a pending review focus and its captured change', () => {
  let state = focusReview(activeState('session-a'), 'src/app.ts', capturedChange);
  assert.equal(state.reviewFocusPath, 'src/app.ts');
  assert.equal(state.reviewFocusChange, capturedChange);

  // The request belongs to session-a; it must not fire in session-b's panel.
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'session-b' });
  assert.equal(state.reviewFocusPath, null);
  assert.equal(state.reviewFocusChange, null);

  // Re-selecting the already-active session keeps an in-flight request alive.
  state = focusReview(state, 'src/b.ts');
  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'session-b' });
  assert.equal(state.reviewFocusPath, 'src/b.ts');
});
