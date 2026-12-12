import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  CanvasImageSaveResult,
  CanvasPreviewCaptureResult,
  CanvasPreviewCaptureRequest,
} from '../../lib/desktopContract';
import type { PreviewVector } from './previewDocument';
import {
  answerCaptureRequest,
  CanvasImageError,
  captureCanvasImage,
  DEMAND_WAIT_MS,
  exportCanvasImage,
  exportCanvasSvg,
  onCanvasImageCaptured,
  onCanvasPreviewShown,
  readCanvasVector,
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
  const saves: [string, string][] = [];
  const svgSaves: [string, string][] = [];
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
        canvasImageSave: (...args: [string, string]) => {
          saves.push(args);
          return Promise.resolve<CanvasImageSaveResult>({ ok: true });
        },
        canvasSvgSave: (...args: [string, string]) => {
          svgSaves.push(args);
          return Promise.resolve<CanvasImageSaveResult>({ ok: true });
        },
      },
    },
  });
  return {
    pending,
    cancelled,
    saves,
    svgSaves,
    close: () => Reflect.deleteProperty(globalThis, 'window'),
  };
}

function mount(guestId: number, vector: PreviewVector | null = null) {
  return registerCanvasPreview('cv_01', ref, {
    guestId,
    generation: guestId,
    width: 720,
    height: 720,
    scaleFactor: 2,
    vector: () => Promise.resolve(vector),
  });
}

test('an abort settles before the compositor answers and releases the request', async () => {
  const desktop = desktopCapture();
  const release = mount(41);
  try {
    const controller = new AbortController();
    const capture = captureCanvasImage('cv_01', ref, controller.signal);
    assert.equal(desktop.pending.length, 1);
    controller.abort();
    await assert.rejects(capture, (error: unknown) => error instanceof CanvasImageError);
    assert.deepEqual(desktop.cancelled, [desktop.pending[0].request.requestId]);
    desktop.pending[0].answer({
      ok: true,
      mediaType: 'image/png',
      bytes: new Uint8Array([1, 2, 3]),
    });
  } finally {
    release();
    desktop.close();
  }
});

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

test('releasing the preview slot cancels a pending capture', async () => {
  const desktop = desktopCapture();
  const release = mount(41);
  try {
    const capture = captureCanvasImage('cv_01', ref, new AbortController().signal);
    release();
    await assert.rejects(capture, (error: unknown) => error instanceof CanvasImageError);
    assert.deepEqual(desktop.cancelled, [desktop.pending[0].request.requestId]);
  } finally {
    desktop.close();
  }
});

test('a preview that becomes ready after the vector was first read is announced', async () => {
  assert.equal(await readCanvasVector('cv_01', ref), null);
  let shown = 0;
  const stopListening = onCanvasPreviewShown('cv_01', ref, () => (shown += 1));
  const release = mount(41, { svg: '<svg/>' });
  try {
    assert.equal(shown, 1);
    assert.deepEqual(await readCanvasVector('cv_01', ref), { svg: '<svg/>' });
  } finally {
    stopListening();
    release();
  }
});

test('a picture main keeps reaches the listeners of that revision, a failed capture does not', async () => {
  const desktop = desktopCapture();
  const release = mount(41);
  let landed = 0;
  const stopListening = onCanvasImageCaptured('cv_01', ref, () => (landed += 1));
  try {
    const failed = captureCanvasImage('cv_01', ref, new AbortController().signal);
    desktop.pending[0].answer({
      ok: false,
      error: { code: 'capture_unavailable', message: 'Not painted yet.' },
    });
    await assert.rejects(failed, (error: unknown) => error instanceof CanvasImageError);
    assert.equal(landed, 0);

    const kept = captureCanvasImage('cv_01', ref, new AbortController().signal);
    desktop.pending[1].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([1]) });
    await kept;
    assert.equal(landed, 1);

    stopListening();
    const unheard = captureCanvasImage('cv_01', ref, new AbortController().signal);
    desktop.pending[2].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([2]) });
    await unheard;
    assert.equal(landed, 1);
  } finally {
    release();
    desktop.close();
  }
});

test('export saves the capture main kept for its request, without forwarding renderer bytes', async () => {
  const desktop = desktopCapture();
  const release = mount(41);
  try {
    const exported = exportCanvasImage('cv_01', ref, 'design', 3, new AbortController().signal);
    assert.deepEqual(desktop.saves, []);
    const request = desktop.pending[0].request;
    assert.equal(request.canvasId, 'cv_01');
    assert.equal(request.designId, 'dsg_01');
    assert.equal(request.revisionId, 'rev_01');
    assert.equal(request.scaleFactor, 3);
    assert.equal(request.retain, true);
    desktop.pending[0].answer({
      ok: true,
      mediaType: 'image/png',
      bytes: new Uint8Array([1, 2, 3]),
    });

    assert.equal(await exported, true);
    assert.deepEqual(desktop.saves, [[request.requestId, 'design']]);
  } finally {
    release();
    desktop.close();
  }
});

test('an SVG export saves the live root svg, and refuses a design that is not one', async () => {
  const desktop = desktopCapture();
  let release = mount(41, { svg: '<svg/>' });
  try {
    assert.equal(await exportCanvasSvg('cv_01', ref, 'mark'), true);
    assert.deepEqual(desktop.svgSaves, [['<svg/>', 'mark']]);

    release();
    release = mount(42, { refused: 'not_vector' });
    await assert.rejects(
      exportCanvasSvg('cv_01', ref, 'mark'),
      (error: unknown) => error instanceof CanvasImageError,
    );
    assert.equal(desktop.svgSaves.length, 1);
  } finally {
    release();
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

test('a frame the board was not showing is mounted for the capture and released after it', async () => {
  const desktop = desktopCapture();
  const request = {
    type: 'canvas.captureRequest',
    captureId: 'capture-3',
    canvasId: 'cv_01',
    ...ref,
    image: { format: 'png', scale: null },
  } as const;
  let release = () => {};
  try {
    const answering = answerCaptureRequest(request);
    assert.deepEqual(demandedPreviews('cv_01'), [ref.designId]);
    // The board answers the demand by mounting the frame's preview.
    release = mount(41);
    await new Promise((resolve) => setImmediate(resolve));
    desktop.pending[0].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([1]) });
    assert.equal((await answering).capture.ok, true);
    assert.deepEqual(demandedPreviews('cv_01'), []);
  } finally {
    release();
    desktop.close();
  }
});

test('a render asks the live preview for its scale, or for its root svg', async () => {
  const desktop = desktopCapture();
  let release = mount(41, { refused: 'not_vector' });
  const request = {
    type: 'canvas.captureRequest',
    captureId: 'capture-2',
    canvasId: 'cv_01',
    ...ref,
  } as const;
  try {
    const scaled = answerCaptureRequest({ ...request, image: { format: 'png', scale: 3 } });
    assert.equal(desktop.pending[0].request.scaleFactor, 3);
    desktop.pending[0].answer({ ok: true, mediaType: 'image/png', bytes: new Uint8Array([1]) });
    assert.equal((await scaled).capture.ok, true);

    const refused = await answerCaptureRequest({ ...request, image: { format: 'svg' } });
    assert.equal(refused.capture.ok, false);
    release();
    release = mount(42, { svg: '<svg/>' });
    const vector = await answerCaptureRequest({ ...request, image: { format: 'svg' } });
    assert.deepEqual(vector.capture, { ok: true, svg: '<svg/>' });
  } finally {
    release();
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
