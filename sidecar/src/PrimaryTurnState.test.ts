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
