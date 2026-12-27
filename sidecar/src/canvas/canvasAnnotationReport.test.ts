import assert from 'node:assert/strict';
import test from 'node:test';
import { agentAnnotation } from './canvasAnnotationReport.js';
import type { Annotation } from '@droidex/protocol';

// Two 720×520 frames side by side with the default 80px gap.
const frames = [
  { designId: 'dsg_left', rect: { x: 0, y: 0, width: 720, height: 520 } },
  { designId: 'dsg_right', rect: { x: 800, y: 0, width: 720, height: 520 } },
];
const stamp = { author: { kind: 'user' }, createdAt: 1, updatedAt: 1 } as const;

test('an arrow is over the frames it crosses and points at the one its head reaches', () => {
  const arrow: Annotation = {
    id: 'ann_arrow',
    kind: 'line',
    color: 'red',
    points: [
      { x: 100.4, y: 100 },
      { x: 1000.6, y: 100 },
    ],
    arrowStart: false,
    arrowEnd: true,
    ...stamp,
  };
  assert.deepEqual(agentAnnotation(arrow, frames, 'app-1'), {
    id: 'ann_arrow',
    kind: 'line',
    author: 'user',
    color: 'red',
    points: [
      { x: 100, y: 100 },
      { x: 1001, y: 100 },
    ],
    arrowEnd: true,
    over: ['dsg_left', 'dsg_right'],
    pointsAt: 'dsg_right',
  });
  // An arrow into empty board points at nothing, however close its tail is.
  const outward = { ...arrow, points: [arrow.points[0], { x: 300, y: 900 }] };
  assert.equal(agentAnnotation(outward, frames, 'app-1').pointsAt, undefined);
});
