import assert from 'node:assert/strict';
import test from 'node:test';
import { activeDraftTileId } from '../features/tabs/tabNavigation';
import type { SessionSummary } from '@droidex/protocol';
import { initialState, reducer, type Action, type AppState } from './useStore';

const seedsFor = (state: AppState, appSessionId: string | null) =>
  state.composerSeeds.filter((seed) => seed.appSessionId === appSessionId).map((s) => s.text);

test('each seed is bound to its chat as it arrives and waits there in order', () => {
  let state: AppState = { ...initialState, activeAppSessionId: 'a' };
  state = reducer(state, { type: 'SEED_COMPOSER', text: 'first note' });
  state = reducer(state, { type: 'SEED_COMPOSER', text: 'second note' });
  state = reducer(state, { type: 'SEED_COMPOSER', appSessionId: 'owner', text: 'kept prompt' });
  // Focusing another chat does not move the notes already bound to 'a'.
  state = { ...state, activeAppSessionId: 'b' };
  state = reducer(state, { type: 'SEED_COMPOSER', text: 'note for b' });

  assert.deepEqual(seedsFor(state, 'a'), ['first note', 'second note']);
  assert.deepEqual(seedsFor(state, 'owner'), ['kept prompt']);
  assert.deepEqual(seedsFor(state, 'b'), ['note for b']);
});

test("a draft's seeds wait in its tile and go to the chat it becomes", () => {
  const draft = (state: AppState) =>
    state.composerSeeds.filter((seed) => seed.draftTileId === activeDraftTileId(state));
  // A suggestion picked while the draft is being sent waits for it.
  const sending = [
    { type: 'HOLD_COMPOSE_ORIGIN', holdId: 'c1' },
    {
      type: 'SET_PENDING_COMPOSE',
      clientRef: 'c1',
      text: 'hi',
      skills: [],
      files: [],
      originHoldId: 'c1',
    },
    { type: 'RELEASE_COMPOSE_ORIGIN', holdId: 'c1' },
    { type: 'SEED_COMPOSER', text: 'suggestion' },
  ] satisfies Action[];
  const state = sending.reduce(reducer, { ...initialState, mainView: 'session' });
  assert.equal(draft(state).length, 1);

  // Another tab's draft does not take it.
  assert.deepEqual(draft(reducer(state, { type: 'OPEN_NEW_TAB', product: 'chat' })), []);

  // The chat the draft becomes does.
  const session = { appSessionId: 'n', sessionPurpose: 'chat', updatedAt: 1 } as SessionSummary;
  const created = reducer(state, { type: 'SESSION_CREATED', clientRef: 'c1', session });
  assert.deepEqual(seedsFor(created, 'n'), ['suggestion']);

  // A draft left for a view takes its seeds with it, so the next one starts clean.
  const left = reducer(state, { type: 'OPEN_AUTOMATIONS' });
  assert.deepEqual(left.composerSeeds, []);
  const next = reducer(left, { type: 'START_CHAT', cwd: '', executionMode: 'local' });
  assert.deepEqual(draft(next), []);

  // The sent draft's chat arriving late leaves the new draft's seed where it is.
  const seeded = reducer(next, { type: 'SEED_COMPOSER', text: 'for the new draft' });
  const late = reducer(seeded, { type: 'SESSION_CREATED', clientRef: 'c1', session });
  assert.deepEqual(seedsFor(late, 'n'), []);
  assert.equal(draft(late).length, 1);
});
