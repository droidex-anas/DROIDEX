import assert from 'node:assert/strict';
import test from 'node:test';

import { jumpSettlementAction } from './conversationJumpSettlement';

const PIN = 80;

test('a jump to an estimated row converges to zero offset as measurements refine', () => {
  const drifted = jumpSettlementAction({
    targetIndex: 51,
    targetMounted: true,
    rowViewportDeltaPx: 460,
    distanceFromEndPx: 4000,
    pinThresholdPx: PIN,
  });
  assert.deepEqual(drifted, { type: 'correct', deltaPx: 460 });

  const refined = jumpSettlementAction({
    targetIndex: 51,
    targetMounted: true,
    rowViewportDeltaPx: 129,
    distanceFromEndPx: 4000,
    pinThresholdPx: PIN,
  });
  assert.deepEqual(refined, { type: 'correct', deltaPx: 129 });

  const converged = jumpSettlementAction({
    targetIndex: 51,
    targetMounted: true,
    rowViewportDeltaPx: 0.4,
    distanceFromEndPx: 4000,
    pinThresholdPx: PIN,
  });
  assert.deepEqual(converged, { type: 'settle' });
});

test('an unmounted target re-scrolls unless the scroller rests at the end', () => {
  assert.deepEqual(
    jumpSettlementAction({
      targetIndex: 51,
      targetMounted: false,
      rowViewportDeltaPx: null,
      distanceFromEndPx: 4000,
      pinThresholdPx: PIN,
    }),
    { type: 'rescroll' },
  );
  // Resting at the end with the target gone is a jump to the latest output.
  assert.deepEqual(
    jumpSettlementAction({
      targetIndex: 51,
      targetMounted: false,
      rowViewportDeltaPx: null,
      distanceFromEndPx: 12,
      pinThresholdPx: PIN,
    }),
    { type: 'yield' },
  );
});

test('a target missing from the conversation yields ownership', () => {
  assert.deepEqual(
    jumpSettlementAction({
      targetIndex: null,
      targetMounted: false,
      rowViewportDeltaPx: null,
      distanceFromEndPx: 4000,
      pinThresholdPx: PIN,
    }),
    { type: 'yield' },
  );
});

test('a cancelled settlement never corrects or rescrolls, even mid-feed', () => {
  // Jumping to the latest output clears ownership synchronously, so the
  // settle pass resolves no target and yields instead of rescrolling back
  // to the jump row while the scroller is still travelling to the end.
  assert.deepEqual(
    jumpSettlementAction({
      targetIndex: null,
      targetMounted: false,
      rowViewportDeltaPx: null,
      distanceFromEndPx: 900,
      pinThresholdPx: PIN,
    }),
    { type: 'yield' },
  );
  // An uncancelled target mid-travel still rescrolls: end-yield alone cannot
  // cover the jump, which is why latest-navigation cancels explicitly.
  assert.deepEqual(
    jumpSettlementAction({
      targetIndex: 95,
      targetMounted: false,
      rowViewportDeltaPx: null,
      distanceFromEndPx: 900,
      pinThresholdPx: PIN,
    }),
    { type: 'rescroll' },
  );
});
