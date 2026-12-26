import assert from 'node:assert/strict';
import test from 'node:test';
import {
  reduceFrameDrag,
  type FrameDrag,
  type FrameDragEvent,
  type FrameHandle,
} from './canvasGeometry';
import type { FrameRect } from '@droidex/protocol';

function rect(x: number, y: number, width = 400, height = 300): FrameRect {
  return { x, y, width, height };
}

/** The rect a dragged frame starts from, as the last snapshot acknowledged it. */
const DRAGGED = rect(100, 50);

/** Walks one drag through its moves and reports every rect it committed. */
function runDrag(
  pointers: { x: number; y: number }[],
  scale: number,
  ending: 'release' | 'cancel',
  handle: FrameHandle = 'move',
): { commits: FrameRect[]; drag: FrameDrag | null } {
  let drag: FrameDrag | null = {
    designId: 'dsg_hey',
    pointerId: 1,
    handle,
    expectedLayoutVersion: 3,
    origin: { x: 200, y: 200 },
    startRect: DRAGGED,
    rect: DRAGGED,
  };
  const commits: FrameRect[] = [];
  const step = (event: FrameDragEvent) => {
    const next = reduceFrameDrag(drag, event);
    drag = next.drag;
    if (next.commit) commits.push(next.commit);
  };

  for (const pointer of pointers) step({ type: 'move', pointerId: 1, pointer, scale });
  // The end of the gesture, and then the same end again: a pointerup followed
  // by a lost pointer capture must not write layout twice.
  const end: FrameDragEvent =
    ending === 'release' ? { type: 'release', pointerId: 1 } : { type: 'cancel' };
  step(end);
  step(end);
  return { commits, drag };
}

test('a resize commits once on release and a cancelled one commits nothing', () => {
  const widened = runDrag([{ x: 260, y: 200 }], 1, 'release', 'east');
  assert.deepEqual(widened.commits, [rect(100, 50, 460, 300)]);

  // A resize that ends at the width it started from is not a change.
  assert.deepEqual(
    runDrag(
      [
        { x: 260, y: 200 },
        { x: 200, y: 200 },
      ],
      1,
      'release',
      'east',
    ).commits,
    [],
  );
  assert.deepEqual(runDrag([{ x: 320, y: 300 }], 1, 'cancel', 'southeast').commits, []);
});
