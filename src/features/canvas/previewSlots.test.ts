import assert from 'node:assert/strict';
import test from 'node:test';
import {
  documentSlotOrder,
  NO_PREVIEW_SLOTS,
  reducePreviewSlots,
  type PreviewSlotRequest,
  type PreviewSlots,
} from './previewSlots';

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

test('the interacted frame keeps its slot even after it scrolls out of view', () => {
  const live = reducePreviewSlots(
    NO_PREVIEW_SLOTS,
    request({ visible: ['f', 'a', 'b', 'c', 'd'] }),
  );
  assert.ok(live.live.includes('f'));

  const scrolledAway = reducePreviewSlots(
    live,
    request({ visible: ['a', 'b', 'c', 'd', 'e'], interacted: 'f' }),
  );

  assert.ok(scrolledAway.live.includes('f'), 'the frame being typed into stayed mounted');
  assert.equal(scrolledAway.live.length, 4);
  assert.deepEqual(scrolledAway.released, []);
});

test("a document's nearest tiles take slots from farther live ones, past a small margin", () => {
  const held: PreviewSlots = { live: ['a', 'b', 'c', 'd'], released: [], borrowed: [] };
  const claim = (distancesPx: Record<string, number>) => {
    const order = documentSlotOrder(new Map(Object.entries(distancesPx)), held.live);
    return reducePreviewSlots(held, request({ visible: order, selected: order }));
  };

  const scrolled = claim({ e: 0, a: 100, b: 200, c: 300, d: 400 });
  assert.deepEqual(scrolled.live, ['e', 'a', 'b', 'c']);
  assert.deepEqual(scrolled.released, ['d']);

  // A pixel nearer than 'd' is not reason enough to stop a running preview.
  assert.equal(claim({ a: 0, b: 100, c: 200, d: 300, e: 299 }), held);
});

test('a released frame says so until it is live again', () => {
  const live = reducePreviewSlots(NO_PREVIEW_SLOTS, request({ visible: ['a', 'b', 'c', 'd'] }));

  const movedOn = reducePreviewSlots(live, request({ visible: ['e', 'f', 'c', 'd'] }));
  // 'c' and 'd' are still visible, so they keep the slots they already hold;
  // 'a' and 'b' lost their guests, so returning to them reloads the design.
  assert.deepEqual(movedOn.live, ['c', 'd', 'e', 'f']);
  assert.deepEqual(movedOn.released, ['a', 'b']);

  const back = reducePreviewSlots(movedOn, request({ visible: ['a', 'b', 'c', 'd'] }));
  // 'a' is running again, so it has nothing left to explain; 'e' and 'f' do.
  assert.equal(back.released.includes('a'), false);
  assert.deepEqual(new Set(back.released), new Set(['e', 'f']));
});

test('slots for a deleted design are forgotten', () => {
  const held: PreviewSlots = { live: ['a', 'b'], released: ['c'], borrowed: [] };

  const slots = reducePreviewSlots(held, request({ designIds: ['a'], visible: ['a', 'b', 'c'] }));

  assert.deepEqual(slots.live, ['a']);
  assert.deepEqual(slots.released, []);
});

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
