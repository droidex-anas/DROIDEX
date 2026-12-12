import {
  cancelCanvasPreviewCapture,
  captureCanvasPreview,
  saveCanvasImage,
  saveCanvasSvg,
} from '../../lib/desktop';
import type { CanvasImageSaveResult } from '../../lib/desktopContract';
import { demandPreview } from './previewDemand';
import type { PreviewVector } from './previewDocument';
import type {
  CanvasCommand,
  CanvasFrame,
  CanvasErrorCode,
  CanvasEvent,
  CaptureReport,
  RevisionRef,
} from '@droidex/protocol';

const CAPTURE_DEADLINE_MS = 6_000;
/** How long an agent's capture waits for the board to mount a frame it was not showing. */
export const DEMAND_WAIT_MS = 8_000;
const UNAVAILABLE = 'This design could not be captured. Keep its preview open and try again.';
const NOT_SHOWN =
  'DROIDEX is not showing this revision. Keep the design open on its canvas until its preview appears, then try again.';

type ReportCapture = Extract<CanvasCommand, { type: 'canvas.reportCapture' }>;

export class CanvasImageError extends Error {
  constructor(
    message = UNAVAILABLE,
    readonly code: CanvasErrorCode = 'capture_unavailable',
  ) {
    super(message);
    this.name = 'CanvasImageError';
  }
}

interface LivePreview {
  guestId: number;
  generation: number;
  width: number;
  height: number;
  scaleFactor: number;
  vector: () => Promise<PreviewVector | null>;
  ended: AbortController;
}

type Listeners = Map<string, Set<() => void>>;

const livePreviews = new Map<string, LivePreview>();
const captureListeners: Listeners = new Map();
const shownListeners: Listeners = new Map();

function captureKey(canvasId: string, ref: RevisionRef): string {
  return JSON.stringify([canvasId, ref.designId, ref.revisionId]);
}

function listen(listeners: Listeners, key: string, listener: () => void): () => void {
  const forKey = listeners.get(key) ?? new Set();
  forKey.add(listener);
  listeners.set(key, forKey);
  return () => {
    forKey.delete(listener);
    if (forKey.size === 0 && listeners.get(key) === forKey) listeners.delete(key);
  };
}

function notify(listeners: Listeners, key: string): void {
  for (const listener of listeners.get(key) ?? []) listener();
}

/** The board calls this only after that guest reports ready; release cancels its captures. */
export function registerCanvasPreview(
  canvasId: string,
  ref: RevisionRef,
  preview: Omit<LivePreview, 'ended'>,
): () => void {
  const key = captureKey(canvasId, ref);
  livePreviews.get(key)?.ended.abort();
  const live = { ...preview, ended: new AbortController() };
  livePreviews.set(key, live);
  notify(shownListeners, key);
  return () => {
    if (livePreviews.get(key) !== live) return;
    livePreviews.delete(key);
    live.ended.abort();
  };
}

/** The revision on show, while it has a working build main can capture. */
export function exportableRevision(frame: CanvasFrame): RevisionRef | null {
  const { build, revisionId } = frame;
  if (revisionId === null || build.status !== 'ready' || build.revisionId !== revisionId)
    return null;
  return { designId: frame.designId, revisionId };
}

/** The mounted revision's root `<svg>` or why it has none, or null when no live preview shows it. */
export function readCanvasVector(
  canvasId: string,
  ref: RevisionRef,
): Promise<PreviewVector | null> {
  const preview = livePreviews.get(captureKey(canvasId, ref));
  return preview ? preview.vector() : Promise.resolve(null);
}

/** Calls back each time a live preview of that revision becomes ready. */
export function onCanvasPreviewShown(
  canvasId: string,
  ref: RevisionRef,
  listener: () => void,
): () => void {
  return listen(shownListeners, captureKey(canvasId, ref), listener);
}

/** Calls back each time main keeps a new picture of that revision. */
export function onCanvasImageCaptured(
  canvasId: string,
  ref: RevisionRef,
  listener: () => void,
): () => void {
  return listen(captureListeners, captureKey(canvasId, ref), listener);
}

interface CapturedImage {
  /** Names the capture main kept, when it was asked to keep one for a save. */
  requestId: string;
  mediaType: 'image/png';
  bytes: Uint8Array;
}

/**
 * Captures the mounted revision, independently of any source write or turn,
 * at the display's scale unless the caller names another.
 */
export function captureCanvasImage(
  canvasId: string,
  ref: RevisionRef,
  signal: AbortSignal,
  scaleFactor?: number,
  retain = false,
): Promise<CapturedImage> {
  const key = captureKey(canvasId, ref);
  const preview = livePreviews.get(key);
  if (!preview || signal.aborted || preview.ended.signal.aborted)
    return Promise.reject(new CanvasImageError());

  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (result: CapturedImage | CanvasImageError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      preview.ended.signal.removeEventListener('abort', cancel);
      if (result instanceof CanvasImageError) reject(result);
      else resolve(result);
    };
    const cancel = () => {
      void cancelCanvasPreviewCapture(requestId).catch(() => undefined);
      finish(new CanvasImageError());
    };
    const timeout = setTimeout(() => {
      void cancelCanvasPreviewCapture(requestId).catch(() => undefined);
      finish(new CanvasImageError('Capturing this design took too long. Try again.'));
    }, CAPTURE_DEADLINE_MS);
    signal.addEventListener('abort', cancel, { once: true });
    preview.ended.signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted || preview.ended.signal.aborted) {
      cancel();
      return;
    }
    void captureCanvasPreview({
      requestId,
      guestId: preview.guestId,
      canvasId,
      designId: ref.designId,
      revisionId: ref.revisionId,
      generation: preview.generation,
      width: preview.width,
      height: preview.height,
      scaleFactor: scaleFactor ?? preview.scaleFactor,
      retain,
    }).then(
      (result) => {
        // Main keeps every picture it reports, even one this request no longer wants.
        if (result.ok) notify(captureListeners, key);
        if (settled) return;
        if (livePreviews.get(key) !== preview) {
          cancel();
          return;
        }
        finish(
          result.ok
            ? { requestId, mediaType: result.mediaType, bytes: result.bytes }
            : new CanvasImageError(result.error.message),
        );
      },
      () => {
        finish(new CanvasImageError());
      },
    );
  });
}

/**
 * The OS dialog chooses the destination; generated code never supplies a path.
 * Main saves the capture it kept for this request, not the revision's latest.
 */
export async function exportCanvasImage(
  canvasId: string,
  ref: RevisionRef,
  suggestedName: string,
  scaleFactor: number,
  signal: AbortSignal,
): Promise<boolean> {
  const { requestId } = await captureCanvasImage(canvasId, ref, signal, scaleFactor, true);
  return saved(await saveCanvasImage(requestId, suggestedName));
}

/** Reads the root `<svg>` afresh, so the file is the revision on show; main writes only its sanitised rebuild. */
export async function exportCanvasSvg(
  canvasId: string,
  ref: RevisionRef,
  suggestedName: string,
): Promise<boolean> {
  const vector = await readCanvasVector(canvasId, ref);
  if (!vector || !('svg' in vector))
    throw new CanvasImageError(
      'This design is no longer a single SVG. Export it as a PNG instead.',
    );
  return saved(await saveCanvasSvg(vector.svg, suggestedName));
}

function saved(result: CanvasImageSaveResult): boolean {
  if (result.ok) return true;
  if ('cancelled' in result) return false;
  throw new CanvasImageError(result.message, result.code);
}

/** Resolves true once a live preview of that revision is ready, or false after `waitMs`. */
function previewShown(canvasId: string, ref: RevisionRef, waitMs: number): Promise<boolean> {
  if (livePreviews.has(captureKey(canvasId, ref))) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (shown: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(shown);
    };
    const stop = onCanvasPreviewShown(canvasId, ref, () => {
      finish(true);
    });
    const timer = setTimeout(() => {
      finish(false);
    }, waitMs);
  });
}

/**
 * An agent's screenshot or render, answered from this page's live preview of
 * exactly that revision. A frame the board is not showing is mounted for the
 * capture and released after it; a page with no board for it says so.
 */
export async function answerCaptureRequest(
  request: Extract<CanvasEvent, { type: 'canvas.captureRequest' }>,
): Promise<ReportCapture> {
  const { canvasId, designId, revisionId } = request;
  const ref = { designId, revisionId };
  // Every capture holds the preview until it settles, even one already shown:
  // another capture that mounted it may finish and release it first.
  const shown = livePreviews.has(captureKey(canvasId, ref));
  const withdraw = demandPreview(canvasId, designId);
  try {
    if (!shown && !(await previewShown(canvasId, ref, DEMAND_WAIT_MS)))
      return reportCapture(request, { ok: false, message: NOT_SHOWN });
    return await captureShown(request);
  } finally {
    withdraw();
  }
}

function reportCapture(
  request: Extract<CanvasEvent, { type: 'canvas.captureRequest' }>,
  capture: CaptureReport,
): ReportCapture {
  return {
    type: 'canvas.reportCapture',
    requestId: crypto.randomUUID(),
    captureId: request.captureId,
    capture,
  };
}

async function captureShown(
  request: Extract<CanvasEvent, { type: 'canvas.captureRequest' }>,
): Promise<ReportCapture> {
  const { canvasId, designId, revisionId, image } = request;
  const ref = { designId, revisionId };
  if (image.format === 'svg') {
    const vector = await readCanvasVector(canvasId, ref);
    if (vector === null) return reportCapture(request, { ok: false, message: NOT_SHOWN });
    if ('svg' in vector) return reportCapture(request, { ok: true, svg: vector.svg });
    return reportCapture(request, {
      ok: false,
      message:
        vector.refused === 'too_large'
          ? 'This design’s SVG is over 256 KiB. Render it as a PNG.'
          : 'This design is not a single root <svg>, so it has no SVG. Render it as a PNG.',
    });
  }
  try {
    const { bytes } = await captureCanvasImage(
      canvasId,
      ref,
      new AbortController().signal,
      image.scale ?? undefined,
    );
    return reportCapture(request, { ok: true, png: base64(bytes) });
  } catch (error) {
    return reportCapture(request, {
      ok: false,
      message: error instanceof CanvasImageError ? error.message : UNAVAILABLE,
    });
  }
}

export function base64(bytes: Uint8Array): string {
  let binary = '';
  // Chunked so a multi-megabyte capture never overflows the argument list.
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}
