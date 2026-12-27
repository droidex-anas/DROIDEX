import assert from 'node:assert/strict';
import test from 'node:test';
import { lookFromId, parseBotLook, randomLook } from './bots.js';

/** A seeded random source, so a failing case can be replayed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

test('a saved look with a part that no longer exists keeps everything else', () => {
  const look = randomLook(seeded(7));
  const parsed = parseBotLook({ ...look, eyes: 'laser' }, 'chief-of-staff');
  assert.deepEqual(parsed, { ...look, eyes: lookFromId('chief-of-staff').eyes });
});
