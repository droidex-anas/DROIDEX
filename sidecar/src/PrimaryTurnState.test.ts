import assert from 'node:assert/strict';
import test from 'node:test';

import { PrimaryTurnState } from './PrimaryTurnState.js';

test('a stale delegated flush cannot release a newer delegated turn', () => {
  const state = new PrimaryTurnState();
  const settled = Promise.resolve();
  const firstTurn = state.beginDelegatedTurn(settled);
  state.endDelegatedTurn();
  const nextTurn = state.beginDelegatedTurn(settled);
  assert.equal(state.releaseDelegatedTurn(firstTurn), false);
  assert.equal(state.isCurrentDelegated(firstTurn), false);
  assert.equal(state.settle(), false);
  assert.equal(state.releaseDelegatedTurn(nextTurn), true);
  assert.equal(state.settle(), true);
  assert.equal(state.isCurrentDelegated(nextTurn), true);
});

test('stopped marks only an accepted stop of an active turn and clears on the next turn', () => {
  const state = new PrimaryTurnState();
  // Idle stop leaves no mark.
  const idleStop = state.requestStop(false);
  assert.equal(state.acknowledgeStop(idleStop), true);
  assert.equal(state.summaryFields(false, 'stop-receipt').stopped, undefined);

  // Stop while starting (intake) marks stopped right away.
  const intakeStop = state.requestStop(true);
  assert.equal(state.acknowledgeStop(intakeStop), true);
  assert.equal(state.summaryFields(false, 'stop-receipt').stopped, true);
  assert.equal(state.summaryFields(false, 'current').stopped, true);

  // Starting the next turn clears stopped, and a stale stop cannot restore it.
  const turn = state.beginTypedTurn('hello');
  state.attachTypedPromise(turn, Promise.resolve());
  assert.equal(state.summaryFields(false, 'current').stopped, undefined);
  assert.equal(state.acknowledgeStop(intakeStop), false);
  assert.equal(state.summaryFields(false, 'current').stopped, undefined);

  // A queued send waiting (e.g. Send now) does not mark stopped.
  state.queueSend({ text: 'follow up', order: 1 });
  const sendNowStop = state.requestStop(false);
  assert.equal(state.acknowledgeStop(sendNowStop), true);
  assert.equal(state.summaryFields(false, 'stop-receipt').stopped, undefined);
  state.takeNext();

  // Stopping an active turn marks stopped even when the stream settles before the receipt arrives.
  const activeStop = state.requestStop(false);
  state.endTypedTurn(turn);
  state.settle();
  assert.equal(state.summaryFields(false, 'current').stopped, true);
  assert.equal(state.acknowledgeStop(activeStop), true);
  assert.equal(state.summaryFields(false, 'stop-receipt').stopped, true);
});
