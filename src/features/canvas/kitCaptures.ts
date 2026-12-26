// The pictures of a kit version's previews (design system documents spec §3,
// §7): what a tile shows while it holds no live slot, the cover a picker row
// and the composer chip show, which for an image cover is drawn from the image,
// and the thumbnail of each catalog entry the Components tab lists.
// The sidecar keeps them beside the version; this window reads each when it is
// first shown and swaps in any capture it saves.

import { useEffect, useSyncExternalStore } from 'react';
import { canvasClient } from './canvasClient';
import { base64 } from './captureCanvasImage';
import { KitCaptureCache } from './kitCaptureCache';
import { KitCaptureReads } from './kitCaptureReads';
import {
  MAX_KIT_CAPTURE_BASE64_LENGTH,
  type DesignSystemRef,
  type KitCaptureItem,
} from '@droidex/protocol';
import type { PreviewMode } from './PreviewModeToggle';

// Device pixels up to 2x keep a tile sharp at its own size on a Retina screen.
const MAX_CAPTURE_SCALE = 2;
const MODES: readonly PreviewMode[] = ['light', 'dark'];

// Keyed by kit version, mode and item; held by each mounted tile, row and chip.
// A capture let go is read again from the sidecar when one shows it.
const captures = new KitCaptureCache(32 * 1024 * 1024);
const reads = new KitCaptureReads(8);
const pendingReads = new Map<string, symbol>();
const listeners = new Set<() => void>();

function captureKey(ref: DesignSystemRef, item: KitCaptureItem): string {
  return JSON.stringify([ref.id, ref.version, ref.mode, item]);
}

function show(key: string, png: string | null): void {
  pendingReads.delete(key);
  captures.set(key, png === null ? null : `data:image/png;base64,${png}`);
  for (const listener of listeners) listener();
}

function readCapture(key: string, ref: DesignSystemRef, item: KitCaptureItem): Promise<void> {
  const token = Symbol();
  pendingReads.set(key, token);
  return canvasClient.designSystems
    .readCapture(ref, item)
    .then(
      (png) => {
        if (pendingReads.get(key) === token && captures.needsRead(key)) show(key, png);
      },
      (error: unknown) => {
        console.error('A design system preview capture could not be read:', error);
        if (pendingReads.get(key) !== token || !captures.needsRead(key)) return;
        captures.fail(key);
        for (const listener of listeners) listener();
      },
    )
    .finally(
      // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise
      () => {
        if (pendingReads.get(key) === token) pendingReads.delete(key);
        else if (captures.isHeld(key) && captures.needsRead(key))
          return readCapture(key, ref, item);
      },
    );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The capture's URL: undefined while unread, null when the read failed, that item
 * has not been captured in that mode yet, or `ref` is null. An entry `item` must
 * keep its identity across renders.
 */
export function useKitCapture(
  ref: DesignSystemRef | null,
  item: KitCaptureItem,
): string | null | undefined {
  const key = ref === null ? null : captureKey(ref, item);
  const capture = useSyncExternalStore(subscribe, () => (key === null ? null : captures.get(key)));
  const id = ref?.id;
  const version = ref?.version;
  const mode = ref?.mode;
  useEffect(() => {
    if (key === null || id === undefined || version === undefined || mode === undefined) return;
    const release = captures.hold(key);
    if (captures.needsRead(key))
      reads.request(key, () => readCapture(key, { id, version, mode }, item));
    return () => {
      release();
      if (!captures.isHeld(key)) reads.cancel(key);
    };
  }, [key, id, version, mode, item]);
  return capture;
}

/** A catalog entry's capture is a Components row's thumbnail, which `h-10 w-16` draws at this size. */
export const ENTRY_THUMBNAIL = { width: 64, height: 40 };
// The room left around an entry, so its edge never touches the thumbnail's.
const THUMBNAIL_INSET_PX = 4;
// How far a channel may stray from the page's colour and still be page: antialiasing, not content.
const PAGE_TOLERANCE = 6;

/**
 * Keeps a live preview's pixels as that item's capture: a preview at its own
 * size in device pixels, a catalog entry as its row thumbnail.
 */
export async function keepKitCapture(
  ref: DesignSystemRef,
  item: KitCaptureItem,
  bytes: Uint8Array,
  widthPx: number,
): Promise<void> {
  const png =
    typeof item === 'string' ? await previewPng(bytes, widthPx) : await thumbnailPng(bytes);
  if (png === null) return;
  await canvasClient.designSystems.saveCapture(ref, item, png);
  show(captureKey(ref, item), png);
}

/**
 * Keeps an image cover, whole and centred in the cover's size, as the cover's
 * capture in both modes. The margins stay clear, so a row or chip shows the
 * kit's surface around it.
 */
export async function keepImageCoverCapture(
  kit: Omit<DesignSystemRef, 'mode'>,
  imageUrl: string,
  size: { widthPx: number; heightPx: number },
): Promise<void> {
  const image = new Image();
  image.src = imageUrl;
  await image.decode();
  const scale = deviceScale();
  let png = await letterboxedPng(image, size, scale);
  if (png === null && scale > 1) png = await letterboxedPng(image, size, 1);
  if (png === null) return;
  for (const mode of MODES) {
    const ref = { ...kit, mode };
    await canvasClient.designSystems.saveCapture(ref, 'cover', png);
    show(captureKey(ref, 'cover'), png);
  }
}

function deviceScale(): number {
  return Math.min(MAX_CAPTURE_SCALE, Math.max(1, window.devicePixelRatio));
}

async function previewPng(bytes: Uint8Array, widthPx: number): Promise<string | null> {
  const scale = deviceScale();
  const png = await scaledPng(bytes, Math.round(widthPx * scale));
  // A capture too detailed for the limit at device scale is still worth keeping at CSS scale.
  if (png === null && scale > 1) return scaledPng(bytes, widthPx);
  return png;
}

/**
 * An entry's pixels cropped to what differs from its page's colour, then
 * centred on that colour in the thumbnail, scaled down to fit and never up.
 */
async function thumbnailPng(bytes: Uint8Array): Promise<string | null> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
  try {
    const source = new OffscreenCanvas(bitmap.width, bitmap.height);
    const sourceContext = source.getContext('2d', { willReadFrequently: true });
    const scale = deviceScale();
    const canvas = new OffscreenCanvas(
      ENTRY_THUMBNAIL.width * scale,
      ENTRY_THUMBNAIL.height * scale,
    );
    const context = canvas.getContext('2d');
    if (!sourceContext || !context) return null;
    sourceContext.drawImage(bitmap, 0, 0);
    const pixels = sourceContext.getImageData(0, 0, bitmap.width, bitmap.height);
    const [red, green, blue, alpha] = pixels.data;
    context.fillStyle = `rgb(${String(red)} ${String(green)} ${String(blue)} / ${String(alpha / 255)})`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const box = contentBox(pixels);
    if (box !== null) {
      const room = THUMBNAIL_INSET_PX * scale;
      const fit = Math.min(
        (canvas.width - 2 * room) / box.width,
        (canvas.height - 2 * room) / box.height,
        1,
      );
      const width = box.width * fit;
      const height = box.height * fit;
      context.drawImage(
        source,
        box.x,
        box.y,
        box.width,
        box.height,
        (canvas.width - width) / 2,
        (canvas.height - height) / 2,
        width,
        height,
      );
    }
    return await encodedPng(canvas);
  } finally {
    bitmap.close();
  }
}

/** The smallest box holding every pixel unlike the top-left one, the page's; null on a blank page. */
function contentBox({ data, width, height }: ImageData) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const isPage =
        Math.abs(data[at] - data[0]) <= PAGE_TOLERANCE &&
        Math.abs(data[at + 1] - data[1]) <= PAGE_TOLERANCE &&
        Math.abs(data[at + 2] - data[2]) <= PAGE_TOLERANCE &&
        Math.abs(data[at + 3] - data[3]) <= PAGE_TOLERANCE;
      if (isPage) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < 0) return null;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** The PNG at most `widthPx` pixels wide as base64, or null when it is over the sidecar's limit. */
async function scaledPng(bytes: Uint8Array, widthPx: number): Promise<string | null> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
  try {
    const scale = Math.min(1, widthPx / bitmap.width);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    return await encodedPng(canvas);
  } finally {
    bitmap.close();
  }
}

async function letterboxedPng(
  image: HTMLImageElement,
  size: { widthPx: number; heightPx: number },
  scale: number,
): Promise<string | null> {
  const canvas = new OffscreenCanvas(
    Math.round(size.widthPx * scale),
    Math.round(size.heightPx * scale),
  );
  const context = canvas.getContext('2d');
  if (!context) return null;
  const fit = Math.min(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
  const width = image.naturalWidth * fit;
  const height = image.naturalHeight * fit;
  context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  return encodedPng(canvas);
}

async function encodedPng(canvas: OffscreenCanvas): Promise<string | null> {
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const encoded = base64(new Uint8Array(await blob.arrayBuffer()));
  return encoded.length <= MAX_KIT_CAPTURE_BASE64_LENGTH ? encoded : null;
}
