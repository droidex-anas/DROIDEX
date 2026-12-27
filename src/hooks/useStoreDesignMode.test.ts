import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState, reducer, type AppState } from './useStore';
import { activeProduct } from '../features/tabs/tabStrip';
import { isDesignChat } from '../lib/chatMetadata';
import { sessionSummary } from '../test/sessionSummary';

const chat = (appSessionId: string) =>
  sessionSummary(appSessionId, { providerSessionId: `provider-${appSessionId}`, goal: 'design' });

/** Starts a draft the way the Design home does: it promises a new canvas. */
function designHome(state: AppState): AppState {
  return reducer(state, {
    type: 'START_CHAT',
    cwd: '',
    executionMode: 'local',
    canvas: { canvasId: null },
  });
}

/** Sends a draft's first message, which is what hands its canvas to a create. */
function send(state: AppState, clientRef: string): AppState {
  const held = reducer(state, { type: 'HOLD_COMPOSE_ORIGIN', holdId: `hold-${clientRef}` });
  return reducer(held, {
    type: 'SET_PENDING_COMPOSE',
    clientRef,
    text: 'Design a pricing card',
    skills: [],
    files: [],
    originHoldId: `hold-${clientRef}`,
    canvas: state.draftChat?.canvas,
  });
}

/** The create's reply: the chat now exists. */
function created(state: AppState, clientRef: string, appSessionId: string): AppState {
  return reducer(state, { type: 'SESSION_CREATED', clientRef, session: chat(appSessionId) });
}

test('an unrelated create cannot take a design draft its prompt never started', () => {
  // An ordinary chat is sent first, then the user enters Design; the ordinary
  // chat's reply arrives last.
  const ordinarySent = send(
    reducer(initialState, { type: 'START_CHAT', cwd: '/repo', executionMode: 'local' }),
    'ref-ordinary',
  );
  const home = designHome(ordinarySent);
  const landed = created(home, 'ref-ordinary', 'session-ordinary');

  assert.deepEqual(landed.canvasChatRequests, {});
  assert.equal(isDesignChat(landed.chatMetadata['session-ordinary']), false);
});

test('a send preparing in the background leaves the next draft alone', () => {
  const first = reducer(initialState, {
    type: 'START_CHAT',
    cwd: '',
    executionMode: 'local',
    canvas: { canvasId: 'canvas-a' },
  });
  const next = reducer(first, {
    type: 'START_CHAT',
    cwd: '',
    executionMode: 'local',
    canvas: { canvasId: 'canvas-b' },
  });
  const submitted = reducer(next, {
    type: 'SET_PENDING_COMPOSE',
    clientRef: 'ref-a',
    text: 'First design',
    skills: [],
    files: [],
    originHoldId: null,
    canvas: first.draftChat?.canvas,
  });
  assert.deepEqual(submitted.canvasChatRequests, { 'ref-a': { appSessionId: null } });
  assert.equal(submitted.draftChat, next.draftChat);
});

test('overlapping Design sends open panes for their own chats, whichever reply lands first', () => {
  const draftOn = (state: AppState, canvasId: string) =>
    reducer(state, { type: 'START_CHAT', cwd: '', executionMode: 'local', canvas: { canvasId } });
  const first = send(draftOn(initialState, 'canvas-a'), 'ref-a');
  const second = send(draftOn(first, 'canvas-b'), 'ref-b');

  const afterB = created(created(second, 'ref-a', 'chat-a'), 'ref-b', 'chat-b');
  assert.deepEqual(afterB.canvasChatRequests, {
    'ref-a': { appSessionId: 'chat-a' },
    'ref-b': { appSessionId: 'chat-b' },
  });

  // Each pane request is settled by its own chat.
  const settledA = reducer(afterB, { type: 'CANVAS_CHAT_SETTLED', appSessionId: 'chat-a' });
  assert.deepEqual(settledA.canvasChatRequests, { 'ref-b': { appSessionId: 'chat-b' } });
});

test('a design send stays a design, and its canvas request outlives its draft, navigation and the next draft', () => {
  const sent = send(designHome(initialState), 'ref-design');
  assert.equal(activeProduct(sent), 'design');
  const elsewhere = reducer(sent, { type: 'SET_ACTIVE_SESSION', id: 'session-other' });
  assert.deepEqual(elsewhere.canvasChatRequests, sent.canvasChatRequests);
  assert.equal(elsewhere.draftChat, null);

  const backInChat = reducer(sent, { type: 'SET_PRODUCT_MODE', mode: 'chat' });
  assert.equal(backInChat.draftChat?.canvas, undefined);
  assert.deepEqual(backInChat.canvasChatRequests, sent.canvasChatRequests);

  const nextDraft = designHome(elsewhere);
  assert.deepEqual(nextDraft.canvasChatRequests, sent.canvasChatRequests);

  // And it still learns its chat once that create replies.
  const landed = created(nextDraft, 'ref-design', 'session-design');
  assert.deepEqual(landed.canvasChatRequests['ref-design'], { appSessionId: 'session-design' });
});
