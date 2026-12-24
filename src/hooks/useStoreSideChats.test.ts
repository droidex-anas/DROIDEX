import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer, type AppState } from './useStore';
import { currentSideChat } from '../lib/sideChats';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { organized } from '../test/chatOrganization';
import { sessionSummary } from '../test/sessionSummary';

const chat = (appSessionId: string, overrides: Partial<SessionSummary> = {}) =>
  sessionSummary(appSessionId, {
    providerSessionId: appSessionId,
    goal: appSessionId,
    cwd: '/workspace',
    ...overrides,
  });

function withSource(): AppState {
  return {
    ...initialState,
    sessions: { source: chat('source') },
    sessionOrder: ['source'],
    activeAppSessionId: 'source',
    utilityPanels: {},
  };
}

function startSideChat(state: AppState, clientRef: string, prompt: string): AppState {
  const requested = reducer(state, {
    type: 'FORK_REQUESTED',
    clientRef,
    fork: { kind: 'side', sourceAppSessionId: 'source', prompt },
  });
  return reducer(requested, {
    type: 'SHOW_SIDE_CHAT',
    sourceAppSessionId: 'source',
    view: { kind: 'starting', clientRef, prompt },
  });
}

const sideLineage = { kind: 'side' as const, sourceAppSessionId: 'source', forkedAt: 500 };

test('a side chat opens beside its source without taking over the chat', () => {
  let state = startSideChat(withSource(), 'ref-1', 'Why this order?');
  const panel = state.utilityPanels['source'];
  assert.equal(panel?.tabs.find((tab) => tab.id === panel.activeTabId)?.tool, 'side');

  state = reducer(state, {
    type: 'SESSION_FORKED',
    clientRef: 'ref-1',
    session: chat('side-1', { lineage: sideLineage }),
  });

  assert.equal(state.activeAppSessionId, 'source');
  assert.deepEqual(state.pendingForks, {});
  assert.deepEqual(state.sideChats['source']?.view, { kind: 'current' });
  // The question shows at the branch point, where the side chat's view begins.
  const [seed] = state.transcripts['side-1'] ?? [];
  assert.equal(seed?.text, 'Why this order?');
  assert.equal(seed?.ts, 500);
});

test('a side chat branched across harnesses also stays beside its source', () => {
  let state = startSideChat(withSource(), 'ref-2', 'Ask Codex');
  state = reducer(state, {
    type: 'SESSION_CREATED',
    clientRef: 'ref-2',
    session: chat('side-2', { provider: 'codex', lineage: sideLineage }),
  });

  assert.equal(state.activeAppSessionId, 'source');
  assert.deepEqual(state.sideChats['source']?.view, { kind: 'current' });
});

test('a failed or abandoned start hands the question back to the side-chat composer', () => {
  const endings: Array<[string, Parameters<typeof reducer>[1]]> = [
    ['create failed', { type: 'SESSION_CREATE_FAILED', clientRef: 'ref-3', message: 'nope' }],
    ['bridge lost', { type: 'SET_CONNECTION', status: 'connecting' }],
  ];
  for (const [label, ending] of endings) {
    const state = reducer(startSideChat(withSource(), 'ref-3', 'Keep this question'), ending);
    assert.deepEqual(state.pendingForks, {}, label);
    assert.deepEqual(state.sideChats['source']?.view, { kind: 'current' }, label);
    assert.equal(state.composerDrafts['side:source']?.text, 'Keep this question', label);
  }
});

test('a start that lands after the user moved on leaves their view alone', () => {
  let state = startSideChat(withSource(), 'ref-4', 'Slow one');
  state = reducer(state, {
    type: 'SHOW_SIDE_CHAT',
    sourceAppSessionId: 'source',
    view: { kind: 'chat', appSessionId: 'side-0' },
  });
  state = reducer(state, {
    type: 'SESSION_FORKED',
    clientRef: 'ref-4',
    session: chat('side-4', { lineage: sideLineage }),
  });

  assert.deepEqual(state.sideChats['source']?.view, { kind: 'chat', appSessionId: 'side-0' });
  assert.ok(state.sessions['side-4']);
});

test('side chats are shown in one place: floating takes them out of the utility pane', () => {
  let state = reducer(withSource(), {
    type: 'SHOW_SIDE_CHAT',
    sourceAppSessionId: 'source',
    view: { kind: 'current' },
  });
  assert.ok(state.utilityPanels['source']?.tabs.some((tab) => tab.tool === 'side'));

  state = reducer(state, {
    type: 'PLACE_SIDE_CHATS',
    sourceAppSessionId: 'source',
    placement: 'floating',
  });
  assert.equal(
    state.utilityPanels['source']?.tabs.some((tab) => tab.tool === 'side'),
    false,
  );

  // Showing a view of minimized side chats brings the window back.
  state = reducer(state, {
    type: 'PLACE_SIDE_CHATS',
    sourceAppSessionId: 'source',
    placement: 'minimized',
  });
  state = reducer(state, {
    type: 'SHOW_SIDE_CHAT',
    sourceAppSessionId: 'source',
    view: { kind: 'current' },
  });
  assert.equal(state.sideChats['source']?.placement, 'floating');

  state = reducer(state, {
    type: 'PLACE_SIDE_CHATS',
    sourceAppSessionId: 'source',
    placement: 'docked',
  });
  assert.ok(state.utilityPanels['source']?.tabs.some((tab) => tab.tool === 'side'));
});

test('a new side chat opens where Settings says, and an open one stays where it is', () => {
  const floatingByDefault: AppState = { ...withSource(), sideChatDefaultPlacement: 'floating' };
  let state = startSideChat(floatingByDefault, 'ref-7', 'Pop this out');
  assert.equal(state.sideChats['source']?.placement, 'floating');
  assert.equal(
    state.utilityPanels['source']?.tabs.some((tab) => tab.tool === 'side') ?? false,
    false,
  );

  state = reducer(state, {
    type: 'SESSION_FORKED',
    clientRef: 'ref-7',
    session: chat('side-7', { lineage: sideLineage }),
  });
  state = reducer(state, {
    type: 'PLACE_SIDE_CHATS',
    sourceAppSessionId: 'source',
    placement: 'docked',
  });
  state = reducer(state, {
    type: 'CLOSE_UTILITY_TAB',
    tabId: state.utilityPanels['source']?.activeTabId ?? '',
  });
  // Docked by hand and only its tab closed: asking again brings the tab back.
  state = reducer(state, {
    type: 'SHOW_SIDE_CHAT',
    sourceAppSessionId: 'source',
    view: { kind: 'current' },
  });
  assert.equal(state.sideChats['source']?.placement, 'docked');
  assert.ok(state.utilityPanels['source']?.tabs.some((tab) => tab.tool === 'side'));
});

test('closing a side chat deletes it, so the next question starts a fresh one', () => {
  let state = startSideChat(withSource(), 'ref-6', 'First question');
  state = reducer(state, {
    type: 'SESSION_FORKED',
    clientRef: 'ref-6',
    session: chat('side-6', { lineage: sideLineage }),
  });
  assert.equal(
    currentSideChat(state.sessions, state.chatMetadata, 'source')?.appSessionId,
    'side-6',
  );

  state = reducer(state, { type: 'CLOSE_SIDE_CHAT', sourceAppSessionId: 'source' });
  state = reducer(state, organized(state, 'side-6', { deletedAt: 1 }));

  assert.equal(currentSideChat(state.sessions, state.chatMetadata, 'source'), undefined);
  assert.ok(state.chatMetadata['side-6']?.deletedAt);
  assert.equal(
    state.utilityPanels['source']?.tabs.some((tab) => tab.tool === 'side'),
    false,
  );
});

test('a side-chat answer waits in the composer until the prompt that carries it is sent', () => {
  let state = reducer(withSource(), {
    type: 'ATTACH_SIDE_CHAT_REPLY',
    sourceAppSessionId: 'source',
    reply: 'First answer',
  });
  state = reducer(state, {
    type: 'ATTACH_SIDE_CHAT_REPLY',
    sourceAppSessionId: 'source',
    reply: 'First answer',
  });
  assert.deepEqual(state.sideChats['source']?.attachedReplies, ['First answer']);

  // One attached while the prompt was in flight stays for the next prompt.
  state = reducer(state, {
    type: 'ATTACH_SIDE_CHAT_REPLY',
    sourceAppSessionId: 'source',
    reply: 'Second answer',
  });
  state = reducer(state, {
    type: 'DETACH_SIDE_CHAT_REPLIES',
    sourceAppSessionId: 'source',
    replies: ['First answer'],
  });
  assert.deepEqual(state.sideChats['source']?.attachedReplies, ['Second answer']);

  state = reducer(state, {
    type: 'DETACH_SIDE_CHAT_REPLIES',
    sourceAppSessionId: 'source',
    replies: ['Second answer'],
  });
  assert.equal(state.sideChats['source']?.attachedReplies, undefined);
});

test('a persisted docked side chat uses the default panel and stays warm', () => {
  const rowsFor = (appSessionId: string): TranscriptEvent[] =>
    Array.from({ length: 10 }, (_, index) => ({
      id: `${appSessionId}-${index}`,
      appSessionId,
      sourceSessionId: 'primary',
      role: 'primary',
      kind: 'text',
      text: `row ${index}`,
      ts: index,
    }));
  const ids = Array.from({ length: 8 }, (_, index) => `session-${index}`);
  const rows = rowsFor('side');
  const state: AppState = {
    ...initialState,
    sessions: {
      source: chat('source'),
      side: chat('side', { lineage: sideLineage }),
      ...Object.fromEntries(ids.map((id) => [id, chat(id)])),
    },
    sessionOrder: ['source', 'side', ...ids],
    activeAppSessionId: 'source',
    transcripts: Object.fromEntries(ids.map((id) => [id, rowsFor(id)])),
    transcriptViewportPinned: Object.fromEntries(ids.map((id) => [id, true])),
    historyLoaded: Object.fromEntries(ids.map((id) => [id, true])),
    inactiveTranscriptOrder: ids,
    sideChats: {},
    utilityPanels: {
      source: {
        open: true,
        activeTabId: 'side:source',
        tabs: [{ id: 'side:source', tool: 'side', label: 'Side chat' }],
      },
    },
  };

  const next = reducer(state, {
    type: 'SESSION_HISTORY',
    appSessionId: 'side',
    progress: [],
    transcripts: rows,
    mode: 'replace',
  });

  assert.equal(next.historyLoaded.side, true);
  assert.deepEqual(next.transcripts.side, rows);
});
