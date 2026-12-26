import assert from 'node:assert/strict';
import test from 'node:test';

import {
  initialCanvasPaneState,
  reduceCanvasPane,
  type CanvasPaneState,
  CHANGED_SINCE_REVIEW,
  reduceCanvasRemoval,
  REVIEWING_REMOVAL,
} from './canvasState';
import type { CanvasFrame, CanvasRemovalPreview, CanvasSnapshot } from '@droidex/protocol';

function frame(designId: string, name: string): CanvasFrame {
  return {
    designId,
    name,
    rect: { x: 0, y: 0, width: 400, height: 300 },
    layoutVersion: 1,
    revisionId: null,
    designSystem: { id: 'droidex', version: 1, mode: 'light' },
    build: { status: 'pending', generation: 1 },
  };
}

function snapshot(sequence: number, names: string[], canvasId = 'canvas-1'): CanvasSnapshot {
  return {
    canvasId,
    sequence,
    frames: names.map((name, index) => frame(`design-${String(index)}`, name)),
    annotationsVersion: 0,
    annotations: [],
  };
}

function apply(state: CanvasPaneState, ...events: Parameters<typeof reduceCanvasPane>[1][]) {
  return events.reduce(reduceCanvasPane, state);
}

test('a cached attachment loads its canvas and the sidecar answer still decides', () => {
  const cached = initialCanvasPaneState('canvas-1');
  assert.deepEqual(cached, { status: 'loading', canvasId: 'canvas-1' });

  // A canvas the chat no longer has: the cache is dropped, not trusted.
  const gone = reduceCanvasPane(cached, { type: 'attached', canvasId: null });
  assert.deepEqual(gone, { status: 'unattached', error: '' });

  const moved = reduceCanvasPane(cached, { type: 'attached', canvasId: 'canvas-2' });
  assert.deepEqual(moved, { status: 'loading', canvasId: 'canvas-2' });
});

test('snapshots move the projection forward only', () => {
  const loading = initialCanvasPaneState('canvas-1');
  const ready = reduceCanvasPane(loading, { type: 'snapshot', snapshot: snapshot(4, ['Pricing']) });
  assert.deepEqual(ready, {
    status: 'ready',
    canvasId: 'canvas-1',
    snapshot: snapshot(4, ['Pricing']),
    sourceDesignId: null,
  });

  // A resync answers with a snapshot taken before the changes already applied.
  assert.equal(reduceCanvasPane(ready, { type: 'snapshot', snapshot: snapshot(3, []) }), ready);
  // The same sequence again changes nothing, so subscribers are not woken.
  assert.equal(
    reduceCanvasPane(ready, { type: 'snapshot', snapshot: snapshot(4, ['Pricing']) }),
    ready,
  );
  // Another canvas's board belongs to another pane.
  assert.equal(
    reduceCanvasPane(ready, { type: 'snapshot', snapshot: snapshot(9, [], 'canvas-2') }),
    ready,
  );

  const advanced = reduceCanvasPane(ready, {
    type: 'snapshot',
    snapshot: snapshot(5, ['Pricing', 'Checkout']),
  });
  assert.equal(advanced.status === 'ready' && advanced.snapshot.sequence, 5);
});

test('a late snapshot cannot resurrect a board the chat has detached from', () => {
  const detached = apply(
    initialCanvasPaneState('canvas-1'),
    { type: 'snapshot', snapshot: snapshot(4, ['Pricing']) },
    { type: 'attached', canvasId: null },
  );
  assert.deepEqual(detached, { status: 'unattached', error: '' });
  assert.equal(
    reduceCanvasPane(detached, { type: 'snapshot', snapshot: snapshot(5, ['Pricing']) }),
    detached,
  );
});

test('a failed Create stays in recovery until the same request is retried', () => {
  const failed = apply(
    initialCanvasPaneState(null),
    { type: 'attached', canvasId: null },
    { type: 'attaching' },
    { type: 'attach-failed', message: 'DROIDEX is not connected.' },
  );
  assert.deepEqual(failed, { status: 'attach-recovering', message: 'DROIDEX is not connected.' });

  // A read can race an unsettled Create; it cannot re-offer the Create button.
  assert.equal(reduceCanvasPane(failed, { type: 'attached', canvasId: null }), failed);
  assert.equal(reduceCanvasPane(failed, { type: 'attached', canvasId: 'canvas-7' }), failed);

  const retried = apply(failed, { type: 'attaching' }, { type: 'settled', canvasId: 'canvas-7' });
  assert.deepEqual(retried, {
    status: 'loading',
    canvasId: 'canvas-7',
  });
});

test('a removal refused as changed is reviewed again, and only a fresh review is confirmed', () => {
  const preview = (sequence: number): CanvasRemovalPreview => ({
    canvasId: 'canvas-1',
    name: 'Landing',
    sequence,
    attachedAppSessionIds: ['app-1'],
    activeTurnAppSessionIds: [],
    buildingDesignIds: [],
  });
  const reviewed = reduceCanvasRemoval(REVIEWING_REMOVAL, {
    type: 'previewed',
    preview: preview(4),
  });
  const removing = reduceCanvasRemoval(reviewed, { type: 'confirm' });
  assert.deepEqual(removing, { status: 'removing', preview: preview(4) });
  // A second confirm while the first is in flight sends nothing new.
  assert.equal(reduceCanvasRemoval(removing, { type: 'confirm' }), removing);

  const changed = reduceCanvasRemoval(removing, {
    type: 'remove-failed',
    changed: true,
    message: 'That canvas changed after deleting it was reviewed. Review it again.',
  });
  assert.deepEqual(changed, { status: 'reviewing', notice: CHANGED_SINCE_REVIEW });
  assert.equal(reduceCanvasRemoval(changed, { type: 'confirm' }), changed);
  const fresh = reduceCanvasRemoval(changed, { type: 'previewed', preview: preview(5) });
  assert.deepEqual(fresh, {
    status: 'reviewed',
    preview: preview(5),
    notice: CHANGED_SINCE_REVIEW,
  });

  // Any other failure keeps the review, which a retried removal may carry again.
  const failed = reduceCanvasRemoval(reduceCanvasRemoval(fresh, { type: 'confirm' }), {
    type: 'remove-failed',
    changed: false,
    message: 'That canvas could not be deleted. Try again.',
  });
  assert.deepEqual(failed, {
    status: 'reviewed',
    preview: preview(5),
    notice: 'That canvas could not be deleted. Try again.',
  });
});
