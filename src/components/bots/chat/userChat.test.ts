import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialState, StaticStoreProvider } from '../../../hooks/useStore';
import { sessionSummary } from '../../../test/sessionSummary';
import { useUserChat, type UserChat } from './userChat';

function read(id: string): UserChat | undefined {
  let chat: UserChat | undefined;
  const Reader = () => {
    chat = useUserChat(id);
    return null;
  };
  const live = { phase: 'running', streaming: true } as const;
  const state = {
    ...initialState,
    sessions: {
      working: sessionSummary('working', live),
      asking: sessionSummary('asking', live),
      planned: sessionSummary('planned', { phase: 'awaiting_plan_approval' }),
      deleted: sessionSummary('deleted'),
    },
    chatMetadata: { deleted: { deletedAt: 1 } },
    pendingQuestions: { asking: [{ requestId: 'q', questions: [] }] },
  };
  const children = createElement(Reader);
  renderToStaticMarkup(createElement(StaticStoreProvider, { state, dispatch: () => {}, children }));
  return chat;
}

function standing(id: string) {
  const chat = read(id);
  return [chat?.status, chat?.standing];
}

test('a chat of the user’s stands as the sidebar says, and needs them before it works', () => {
  assert.deepEqual(standing('working'), ['running', 'Working']);
  assert.deepEqual(standing('asking'), ['needs-you', 'Needs input']);
  assert.deepEqual(standing('planned'), ['needs-you', 'Plan waiting']);
});

test('a chat the user deleted has nothing to show', () => {
  assert.equal(read('deleted'), undefined);
});
