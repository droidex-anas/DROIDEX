import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer, type AppState } from './useStore';
import { persistUtilityPanels, sanitizeUtilityPanels } from '../lib/utilityPanel';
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

function browser(appSessionId: string) {
  return {
    browserSessionId: `browser-${appSessionId}`,
    appSessionId,
    url: 'https://example.com/',
    viewport: { width: 1200, height: 800, deviceScaleFactor: 1 },
    viewportMode: 'fit' as const,
    scroll: { x: 0, y: 0 },
  };
}

test('utility tools are session scoped and opening one hides Context', () => {
  let state = reducer(activeState('session-a'), {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'browser',
  });
  assert.equal(state.rightPanelOpen, false);
  assert.equal(state.utilityPanels['session-a'].open, true);
  assert.equal(state.utilityPanels['session-a'].tabs[0].tool, 'browser');

  state = reducer(state, { type: 'SET_ACTIVE_SESSION', id: 'session-b' });
  state = reducer(state, { type: 'OPEN_UTILITY_TOOL', tool: 'files' });
  assert.equal(state.utilityPanels['session-b'].tabs[0].tool, 'files');
  assert.equal(state.utilityPanels['session-a'].tabs[0].tool, 'browser');
});

test('opening a tool for a background chat leaves the active chat Context open', () => {
  const state = reducer(activeState('session-a'), {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'files',
    appSessionId: 'session-b',
  });
  assert.equal(state.rightPanelOpen, true);
  assert.equal(state.utilityPanels['session-b'].open, true);
});

test('opening Context collapses the active session utility pane without closing tabs', () => {
  let state = reducer(activeState('session-a'), {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'terminal',
    tabId: 'terminal-1',
  });
  state = reducer(state, { type: 'SET_RIGHT_PANEL', open: true });
  assert.equal(state.rightPanelOpen, true);
  assert.equal(state.utilityPanels['session-a'].open, false);
  assert.equal(state.utilityPanels['session-a'].tabs[0].id, 'terminal-1');
});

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

test('browser updates record the page but never open or switch the pane', () => {
  const start = activeState('session-a');
  const state = reducer(start, { type: 'BROWSER_UPDATED', browser: browser('session-a') });

  assert.equal(state.browsers['session-a']?.appSessionId, 'session-a');
  assert.equal(state.utilityPanels, start.utilityPanels);
});

test('a browser is named by the page it shows, not by the last command', () => {
  const page = browser('session-a');
  const { browserSessionId } = page;
  let state = reducer(activeState('session-a'), {
    type: 'BROWSER_UPDATED',
    browser: { ...page, title: 'First page' },
  });
  state = reducer(state, { type: 'BROWSER_TITLED', browserSessionId, title: 'Second page' });
  state = reducer(state, { type: 'BROWSER_UPDATED', browser: { ...page, title: 'First page' } });
  assert.equal(state.browsers['session-a'].title, 'Second page');

  state = reducer(state, { type: 'BROWSER_TITLED', browserSessionId, title: undefined });
  assert.equal(state.browsers['session-a'].title, undefined);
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

test('starting a new chat drops a pending review focus', () => {
  const draft = reducer(focusReview(activeState('session-a'), 'src/app.ts'), {
    type: 'START_CHAT',
    cwd: '/repo',
    executionMode: 'worktree',
  });
  assert.equal(draft.activeAppSessionId, null);
  assert.equal(draft.reviewFocusPath, null);
});

test('a background resume preserves the active session review-focus request', () => {
  const state = reducer(focusReview(activeState('session-a'), 'src/app.ts'), {
    type: 'SESSION_CREATED',
    clientRef: 'resume:session-b',
    session: chat('session-b'),
  });

  assert.equal(state.activeAppSessionId, 'session-a');
  assert.equal(state.reviewFocusPath, 'src/app.ts');
});

test('each review-focus request bumps the request generation', () => {
  const first = focusReview(activeState('session-a'), 'src/app.ts');
  // A repeated click for the same file is a new request: the Review pane's
  // fallback dedupe keys on this id, so it must change to re-arm the chain.
  assert.equal(
    focusReview(first, 'src/app.ts').reviewFocusRequestId,
    first.reviewFocusRequestId + 1,
  );
});

test('closing Review clears a pending captured change even without a focus path', () => {
  let state = focusReview(activeState('session-a'), undefined, capturedChange);
  assert.equal(state.reviewFocusPath, null);
  assert.equal(state.reviewFocusChange, capturedChange);

  state = { ...state, reviewOpenAppSessionId: null, utilityPanels: {} };
  state = reducer(state, { type: 'SET_REVIEW_OPEN', open: false });
  assert.equal(state.reviewFocusChange, null);
});

test('a pull request tab carries its target and reopens instead of duplicating', () => {
  let state = reducer(activeState('session-a'), {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'pull-request',
    tabId: 'pr:/workspace/app:42',
    cwd: '/workspace/app',
    prNumber: 42,
    label: 'PR #42',
  });
  const panel = state.utilityPanels['session-a'];
  assert.equal(panel.open, true);
  assert.equal(panel.tabs.length, 1);
  assert.equal(panel.tabs[0].tool, 'pull-request');
  assert.equal(panel.tabs[0].cwd, '/workspace/app');
  assert.equal(panel.tabs[0].prNumber, 42);
  assert.equal(panel.tabs[0].label, 'PR #42');

  // The same link clicked again reactivates the tab it opened.
  state = reducer(state, { type: 'ACTIVATE_UTILITY_TAB', tabId: 'pr:/workspace/app:42' });
  state = reducer(state, {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'pull-request',
    tabId: 'pr:/workspace/app:42',
    cwd: '/workspace/app',
    prNumber: 42,
    label: 'PR #42',
  });
  assert.equal(state.utilityPanels['session-a'].tabs.length, 1);

  // A different pull request is its own tab.
  state = reducer(state, {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'pull-request',
    tabId: 'pr:/workspace/app:43',
    cwd: '/workspace/app',
    prNumber: 43,
    label: 'PR #43',
  });
  assert.equal(state.utilityPanels['session-a'].tabs.length, 2);
  assert.equal(state.utilityPanels['session-a'].activeTabId, 'pr:/workspace/app:43');
});

test('pull request tabs survive the persistence round trip with their target', () => {
  const state = reducer(activeState('session-a'), {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'pull-request',
    tabId: 'pr:/workspace/app:42',
    cwd: '/workspace/app',
    prNumber: 42,
    label: 'PR #42',
  });
  const persisted = persistUtilityPanels(state.utilityPanels);
  assert.equal(persisted['session-a'].tabs[0].cwd, '/workspace/app');
  assert.equal(persisted['session-a'].tabs[0].prNumber, 42);
  const restored = sanitizeUtilityPanels(JSON.parse(JSON.stringify(persisted)));
  assert.equal(restored['session-a'].tabs[0].tool, 'pull-request');
  assert.equal(restored['session-a'].tabs[0].prNumber, 42);

  // A tab that lost its number or repository restores nothing rather than a
  // broken pane.
  const broken = sanitizeUtilityPanels({
    'session-a': {
      open: true,
      activeTabId: 't1',
      tabs: [{ id: 't1', tool: 'pull-request', label: 'PR #42', cwd: '/workspace/app' }],
    },
  });
  assert.equal(broken['session-a'].tabs.length, 0);
});
