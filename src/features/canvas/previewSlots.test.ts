import assert from 'node:assert/strict';
import test from 'node:test';
import { NO_PREVIEW_SLOTS, reducePreviewSlots, type PreviewSlotRequest } from './previewSlots';

const EVERY_FRAME = ['a', 'b', 'c', 'd', 'e', 'f'];

function request(overrides: Partial<PreviewSlotRequest> = {}): PreviewSlotRequest {
  return {
    designIds: EVERY_FRAME,
    visible: [],
    interacted: null,
    selected: [],
    ...overrides,
  };
}

test('a frame an agent is waiting to capture goes live past the four, wherever it is', () => {
  const slots = reducePreviewSlots(
    NO_PREVIEW_SLOTS,
    request({ visible: ['a', 'b', 'c', 'd', 'e'], demanded: ['f', 'b', 'f', 'gone'] }),
  );

  // The four visible frames keep their slots; 'b' is already live, and a deleted frame is ignored.
  assert.deepEqual(slots.live, ['a', 'b', 'c', 'd', 'f']);

  // Once the capture is done the frame leaves quietly: it had no state of the user's to lose.
  const after = reducePreviewSlots(slots, request({ visible: ['a', 'b', 'c', 'd', 'e'] }));
  assert.deepEqual(after.live, ['a', 'b', 'c', 'd']);
  assert.deepEqual(after.released, []);
});
