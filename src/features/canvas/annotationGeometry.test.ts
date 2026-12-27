import assert from 'node:assert/strict';
import test from 'node:test';
import type { Annotation } from '@droidex/protocol';
import { boxBetween, draftOf, extendStroke } from './annotationGeometry';

test('a box is never empty and never leaves the bounds the sidecar saves', () => {
  assert.deepEqual(boxBetween({ x: 5, y: 5 }, { x: 5, y: 5 }), { x: 5, y: 5, width: 1, height: 1 });
  const far = boxBetween({ x: -2e7, y: 0 }, { x: 1e6, y: 70_000 });
  assert.equal(far.x, -10_000_000);
  assert.equal(far.width, 65_536);
  assert.equal(far.height, 65_536);
});

test('a stroke at the drawn-point budget thins evenly instead of ending', () => {
  let points = [{ x: 0, y: 0 }];
  for (let at = 1; at < 2048; at += 1) points = extendStroke(points, { x: at, y: 0 });
  assert.equal(points.length, 2048);
  assert.equal(extendStroke(points, { x: 2047, y: 0 }), points, 'a repeated point adds nothing');
  const thinned = extendStroke(points, { x: 5000, y: 0 });
  assert.equal(thinned.length, 1025);
  assert.deepEqual(thinned.at(-1), { x: 5000, y: 0 });
});

test('a saved annotation sends back only what the board draws', () => {
  const saved: Annotation = {
    id: 'a',
    color: 'green',
    kind: 'path',
    points: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
    author: { kind: 'agent', chatId: 'chat_1' },
    createdAt: 1,
    updatedAt: 2,
  };
  assert.deepEqual(draftOf(saved), { id: 'a', color: 'green', kind: 'path', points: saved.points });
});
