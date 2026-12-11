import assert from 'node:assert/strict';
import test from 'node:test';
import { demandedPreviews, demandPreview } from './previewDemand';

test('each ask for a frame is withdrawn on its own, once', () => {
  const first = demandPreview('cv_demand', 'dsg_a');
  const second = demandPreview('cv_demand', 'dsg_a');
  assert.deepEqual(demandedPreviews('cv_demand'), ['dsg_a', 'dsg_a']);

  first();
  first();
  assert.deepEqual(demandedPreviews('cv_demand'), ['dsg_a']);

  second();
  assert.deepEqual(demandedPreviews('cv_demand'), []);
});
