import assert from 'node:assert/strict';
import test from 'node:test';
import { demandedPreviews, demandPreview } from './previewDemand';

test('each ask for a frame is withdrawn on its own, once', () => {
  const first = demandPreview('cv_demand', 'dsg_a');
  const other = demandPreview('cv_demand', 'dsg_b');
  const second = demandPreview('cv_demand', 'dsg_a');
  assert.deepEqual(demandedPreviews('cv_demand'), ['dsg_a', 'dsg_b', 'dsg_a']);

  // The frame keeps its place ahead of dsg_b while a capture still holds it.
  first();
  first();
  assert.deepEqual(demandedPreviews('cv_demand'), ['dsg_a', 'dsg_b']);

  second();
  other();
  assert.deepEqual(demandedPreviews('cv_demand'), []);
});
