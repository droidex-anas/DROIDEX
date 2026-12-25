import assert from 'node:assert/strict';
import test from 'node:test';
import { isBotReaction } from '@droidex/protocol';
import { EMOJI_GROUPS, findEmoji, gridRows, gridStep } from './emoji';

test('every emoji on offer is one Bot accepts as a reaction', () => {
  const all = EMOJI_GROUPS.flatMap(({ emoji }) => emoji);
  assert.ok(all.length > 1500);
  assert.deepEqual(
    all.filter(({ emoji }) => !isBotReaction(emoji)),
    [],
  );
});

test('a search finds an emoji by its name first, then by what people call it', () => {
  assert.equal(findEmoji('fire')[0].emoji, '🔥');
  assert.ok(findEmoji('lol').some(({ emoji }) => emoji === '😂'));
  assert.deepEqual(findEmoji('zzzz nothing'), []);
});

test('the arrows keep their column over a group name and stop at the edges', () => {
  const emoji = (count: number) =>
    Array.from({ length: count }, () => ({ emoji: '🔥', name: 'fire', words: [] }));
  // Places 0-7 and 8-9, a name, then 10-17.
  const rows = gridRows([
    { name: 'a', emoji: emoji(10) },
    { name: 'b', emoji: emoji(8) },
  ]);
  assert.equal(gridStep(rows, 5, 'ArrowDown'), 9);
  assert.equal(gridStep(rows, 9, 'ArrowDown'), 11);
  assert.equal(gridStep(rows, 11, 'ArrowUp'), 9);
  assert.equal(gridStep(rows, 3, 'ArrowUp'), 3);
  assert.equal(gridStep(rows, 17, 'ArrowDown'), 17);
  assert.equal(gridStep(rows, 17, 'ArrowRight'), 17);
  assert.equal(gridStep(rows, 0, 'a'), null);
});
