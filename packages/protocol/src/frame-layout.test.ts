import assert from 'node:assert/strict';
import test from 'node:test';
import { alignRects, distributeRects } from './frame-layout.js';
import type { FrameRect } from './canvas-state.js';

function rect(x: number, y: number, width: number, height: number): FrameRect {
  return { x, y, width, height };
}

/** Three frames of different sizes, which is what makes align worth testing. */
const SPREAD = [rect(0, 0, 100, 40), rect(200, 100, 300, 80), rect(600, 300, 60, 200)];

test('align brings a selection onto the edge of its own bounds', () => {
  assert.deepEqual(
    alignRects(SPREAD, 'left').map(({ x }) => x),
    [0, 0, 0],
  );
  assert.deepEqual(
    alignRects(SPREAD, 'right').map(({ x }) => x),
    [560, 360, 600],
  );
  // The bounds run 0–660, so each frame centres on 330.
  assert.deepEqual(
    alignRects(SPREAD, 'centerX').map(({ x, width }) => x + width / 2),
    [330, 330, 330],
  );
  assert.deepEqual(
    alignRects(SPREAD, 'top').map(({ y }) => y),
    [0, 0, 0],
  );
  assert.deepEqual(
    alignRects(SPREAD, 'bottom').map(({ y, height }) => y + height),
    [500, 500, 500],
  );
  assert.deepEqual(
    alignRects(SPREAD, 'centerY').map(({ y, height }) => y + height / 2),
    [250, 250, 250],
  );

  // Align moves frames and never resizes them, and leaves the other axis be.
  for (const edge of ['left', 'centerX', 'right'] as const)
    assert.deepEqual(
      alignRects(SPREAD, edge).map(({ y, width, height }) => [y, width, height]),
      SPREAD.map(({ y, width, height }) => [y, width, height]),
    );
  assert.deepEqual(alignRects([], 'left'), []);
});

test('distribute leaves the outermost frames and makes every gap equal', () => {
  // Widths 100 + 300 + 60 cover 460 of the 660 span, so three frames leave
  // 200 of space in two gaps of 100.
  const spread = distributeRects(SPREAD, 'horizontal');
  assert.deepEqual(
    spread.map(({ x }) => x),
    [0, 200, 600],
  );
  const gaps = [
    spread[1].x - (spread[0].x + spread[0].width),
    spread[2].x - (spread[1].x + spread[1].width),
  ];
  assert.deepEqual(gaps, [100, 100]);

  // The order given is the order returned, whatever order the frames sit in.
  const scrambled = [SPREAD[2], SPREAD[0], SPREAD[1]];
  const sorted = distributeRects(scrambled, 'horizontal');
  assert.deepEqual(
    sorted.map(({ width }) => width),
    scrambled.map(({ width }) => width),
  );
  assert.deepEqual(
    sorted.map(({ x }) => x),
    [600, 0, 200],
  );

  // Vertical uses heights the same way: 40 + 80 + 200 of a 500 span.
  const down = distributeRects(SPREAD, 'vertical');
  assert.deepEqual(
    down.map(({ y }) => y),
    [0, 130, 300],
  );

  // Fewer than three frames, and frames that already overlap their own bounds,
  // have nothing to spread.
  assert.deepEqual(distributeRects(SPREAD.slice(0, 2), 'horizontal'), SPREAD.slice(0, 2));
  const crowded = [rect(0, 0, 400, 40), rect(10, 0, 400, 40), rect(20, 0, 400, 40)];
  assert.deepEqual(distributeRects(crowded, 'horizontal'), crowded);
});
