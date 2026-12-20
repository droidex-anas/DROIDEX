import assert from 'node:assert/strict';
import test from 'node:test';
import { lookFromId, parseBotLook, randomLook, rerollPart } from './bots.js';

/** A seeded random source, so a failing case can be replayed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

test('every random look survives a round trip through the stored-look check', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const look = randomLook(seeded(seed));
    assert.deepEqual(parseBotLook(JSON.parse(JSON.stringify(look)), 'bot'), look);
  }
});

test('a bot with no saved look gets the same face every time', () => {
  assert.deepEqual(lookFromId('chief-of-staff'), lookFromId('chief-of-staff'));
});

test('a saved look with a part that no longer exists keeps everything else', () => {
  const look = randomLook(seeded(7));
  const parsed = parseBotLook({ ...look, eyes: 'laser' }, 'chief-of-staff');
  assert.deepEqual(parsed, { ...look, eyes: lookFromId('chief-of-staff').eyes });
});

test('a saved tilt beyond the lean a face can take is held to it', () => {
  const look = randomLook(seeded(3));
  assert.equal(parseBotLook({ ...look, tilt: 40 }, 'bot')?.tilt, 8);
});

test('something that is not a look at all is refused', () => {
  for (const value of [undefined, null, 'x', [], 42]) {
    assert.equal(parseBotLook(value, 'bot'), null);
  }
});

test('rerolling one part changes that part and nothing else', () => {
  for (const part of ['shape', 'hue', 'eyes', 'head', 'face'] as const) {
    const look = randomLook(seeded(11));
    const next = rerollPart(look, part, seeded(5));
    assert.notEqual(next[part], look[part], part);
    assert.deepEqual({ ...next, [part]: look[part] }, look, part);
  }
});
