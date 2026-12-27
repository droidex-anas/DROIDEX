import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reducer } from './useStore';

test('REORDER_WORKSPACES stores only a full permutation of the known folders', () => {
  const state = {
    ...initialState,
    workspaceCwds: ['/repo/app', '/repo/site', '/repo/api'],
  };
  const reordered = reducer(state, {
    type: 'REORDER_WORKSPACES',
    cwds: ['/repo/api', '/repo/app', '/repo/site'],
  });
  assert.deepEqual(reordered.workspaceCwds, ['/repo/api', '/repo/app', '/repo/site']);

  for (const cwds of [
    ['/repo/api', '/repo/app'],
    ['/repo/api', '/repo/app', '/repo/app'],
    ['/repo/api', '/repo/app', '/repo/unknown'],
  ]) {
    const invalid = reducer(state, { type: 'REORDER_WORKSPACES', cwds });
    assert.equal(invalid, state);
  }
});
