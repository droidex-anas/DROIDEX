import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  CanvasPreviewCaptureResult,
  CanvasPreviewCaptureRequest,
} from '../../lib/desktopContract';
import {
  answerCaptureRequest,
  CanvasImageError,
  captureCanvasImage,
  DEMAND_WAIT_MS,
  registerCanvasPreview,
} from './captureCanvasImage';
import { demandedPreviews } from './previewDemand';

const ref = { designId: 'dsg_01', revisionId: 'rev_01' };

function desktopCapture() {
  const pending: {
    request: CanvasPreviewCaptureRequest;
    answer: (result: CanvasPreviewCaptureResult) => void;
  }[] = [];
  const cancelled: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      droidex: {
        canvasPreviewCapture: (request: CanvasPreviewCaptureRequest) =>
          new Promise<CanvasPreviewCaptureResult>((answer) => pending.push({ request, answer })),
        canvasPreviewCancelCapture: (requestId: string) => {
          cancelled.push(requestId);
          return Promise.resolve(true);
        },
      },
    },
  });
  return {
    pending,
    cancelled,
    close: () => Reflect.deleteProperty(globalThis, 'window'),
  };
}

function mount(guestId: number) {
  return registerCanvasPreview('cv_01', ref, {
    guestId,
    generation: guestId,
    width: 720,
    height: 720,
    scaleFactor: 2,
    vector: () => Promise.resolve(null),
  });
}

test('a replacement generation cancels the old capture and serves only the new guest', async () => {
  const desktop = desktopCapture();
  const releaseOld = mount(41);
  let releaseNew: (() => void) | null = null;
  try {
    const oldCapture = captureCanvasImage('cv_01', ref, new AbortController().signal);
    releaseNew = mount(42);
    await assert.rejects(oldCapture, (error: unknown) => error instanceof CanvasImageError);
    const nextCapture = captureCanvasImage('cv_01', ref, new AbortController().signal);
    assert.equal(desktop.pending[1].request.guestId, 42);
    const bytes = new Uint8Array([4, 5, 6]);
    desktop.pending[0].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([1]) });
    desktop.pending[1].answer({ ok: true, mediaType: 'image/png', bytes });
    assert.deepEqual((await nextCapture).bytes, bytes);
  } finally {
    releaseNew?.();
    releaseOld();
    desktop.close();
  }
});

test("the caller's abort and a released preview slot each cancel a pending capture", async () => {
  const desktop = desktopCapture();
  const release = mount(41);
  try {
    const controller = new AbortController();
    const aborted = captureCanvasImage('cv_01', ref, controller.signal);
    controller.abort();
    await assert.rejects(aborted, (error: unknown) => error instanceof CanvasImageError);
    assert.deepEqual(desktop.cancelled, [desktop.pending[0].request.requestId]);

    const capture = captureCanvasImage('cv_01', ref, new AbortController().signal);
    release();
    await assert.rejects(capture, (error: unknown) => error instanceof CanvasImageError);
    assert.deepEqual(
      desktop.cancelled,
      desktop.pending.map(({ request }) => request.requestId),
    );
    assert.equal(desktop.cancelled.length, 2);
  } finally {
    desktop.close();
  }
});

test('an agent screenshot is answered only from a live preview of that exact revision', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const desktop = desktopCapture();
  const request = {
    type: 'canvas.captureRequest',
    captureId: 'capture-1',
    canvasId: 'cv_01',
    ...ref,
    image: { format: 'png', scale: null },
  } as const;
  try {
    const waiting = answerCaptureRequest(request);
    assert.deepEqual(demandedPreviews('cv_01'), [ref.designId]);
    t.mock.timers.tick(DEMAND_WAIT_MS);
    const unshown = await waiting;
    assert.deepEqual(demandedPreviews('cv_01'), []);
    assert.equal(unshown.captureId, 'capture-1');
    assert.equal(unshown.capture.ok, false);
    assert.equal(desktop.pending.length, 0);

    const release = mount(41);
    try {
      const answering = answerCaptureRequest(request);
      assert.equal(desktop.pending[0].request.revisionId, 'rev_01');
      desktop.pending[0].answer({
        ok: true,
        mediaType: 'image/png',
        bytes: new Uint8Array([137, 80, 78, 71]),
      });
      const shown = await answering;
      assert.deepEqual(shown.capture, { ok: true, png: btoa('\x89PNG') });
    } finally {
      release();
    }
  } finally {
    desktop.close();
  }
});

test('two captures of a frame the board was not showing each hold it until they settle', async () => {
  const desktop = desktopCapture();
  const request = (captureId: string) =>
    ({
      type: 'canvas.captureRequest',
      captureId,
      canvasId: 'cv_01',
      ...ref,
      image: { format: 'png', scale: null },
    }) as const;
  let release = () => {};
  try {
    const first = answerCaptureRequest(request('capture-a'));
    release = mount(41);
    await new Promise((resolve) => setImmediate(resolve));
    const second = answerCaptureRequest(request('capture-b'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(demandedPreviews('cv_01'), [ref.designId, ref.designId]);
    desktop.pending[0].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([1]) });
    assert.equal((await first).capture.ok, true);
    // The first capture's release leaves the second's hold in place.
    assert.deepEqual(demandedPreviews('cv_01'), [ref.designId]);
    desktop.pending[1].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([2]) });
    assert.equal((await second).capture.ok, true);
    assert.deepEqual(demandedPreviews('cv_01'), []);
  } finally {
    release();
    desktop.close();
  }
});
