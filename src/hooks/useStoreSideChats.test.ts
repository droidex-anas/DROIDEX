import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer, type AppState } from './useStore';
import type { SessionSummary } from '@droidex/protocol';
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
