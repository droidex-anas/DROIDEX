import assert from 'node:assert/strict';
import test from 'node:test';
import { variantFrames, type VariantSource } from './variantRequests';

const source: VariantSource = {
  canvasId: 'cv_1',
  revision: { designId: 'd1', revisionId: 'r3' },
  name: 'Hey',
  width: 720,
  height: 520,
  designSystem: { id: 'droidex', version: 2, mode: 'dark' },
};

test('variants are copies of the pinned revision, placed beside the source as its set', () => {
  const input = variantFrames(source, 2, 'm1', ['Hey']);

  assert.deepEqual(input.placeBeside, { designId: 'd1' });
  assert.equal(input.mutationId, 'm1');
  assert.deepEqual(
    input.frames.map((frame) => frame.name),
    ['Hey (Variant 1)', 'Hey (Variant 2)'],
  );
  for (const frame of input.frames) {
    assert.deepEqual(frame.seed, {
      kind: 'revision',
      canvasId: 'cv_1',
      revision: { designId: 'd1', revisionId: 'r3' },
    });
    assert.equal(frame.variantOf, 'd1');
    assert.equal(frame.width, 720);
    assert.equal(frame.height, 520);
    assert.deepEqual(frame.designSystem, source.designSystem);
  }
});
