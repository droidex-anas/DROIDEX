import assert from 'node:assert/strict';
import test from 'node:test';
import { isBotReaction } from '@droidex/protocol';
import { EMOJI_GROUPS } from './emoji';

test('every emoji on offer is one Bot accepts as a reaction', () => {
  const all = EMOJI_GROUPS.flatMap(({ emoji }) => emoji);
  assert.ok(all.length > 1500);
  assert.deepEqual(
    all.filter(({ emoji }) => !isBotReaction(emoji)),
    [],
  );
});
