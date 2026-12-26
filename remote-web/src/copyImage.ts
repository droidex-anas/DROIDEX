const MAX_REMOTE_COPY_BYTES = 8 * 1024 * 1024;

export async function copyImageInBrowser(url: string): Promise<void> {
  const clipboard = window.isSecureContext ? navigator.clipboard : undefined;
  if (typeof clipboard?.write !== 'function' || typeof ClipboardItem === 'undefined') {
    throw new Error(
      'This browser cannot copy images. Update the browser or copy it on your laptop.',
    );
  }
  // Safari only allows a write that starts inside the tap, so the image is read while it waits.
  const png = fetchPng(url);
  const write = clipboard.write([new ClipboardItem({ 'image/png': png })]);
  await Promise.all([png, write]);
}

async function fetchPng(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('The image could not be read for copying.');
  const source = await boundedResponseBlob(response, MAX_REMOTE_COPY_BYTES);
  const mime = normalizedMimeType(source.type);
  if (mime !== 'image/png' && mime !== 'image/svg+xml' && typeof createImageBitmap !== 'function') {
    throw new Error(
      'This browser cannot copy images. Update the browser or copy it on your laptop.',
    );
  }
  const dimensions = assertBrowserImageDimensions(await source.arrayBuffer(), mime);
  return mime === 'image/png' ? source : rasterizeImage(source, mime, dimensions);
}

function normalizedMimeType(type: string): string {
  return type.split(';', 1)[0].trim().toLowerCase();
}

async function boundedResponseBlob(response: Response, maxBytes: number): Promise<Blob> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw remoteCopySizeError();
  const reader = response.body?.getReader();
  if (!reader) {
    const blob = await response.blob();
    if (blob.size > maxBytes) throw remoteCopySizeError();
    return blob;
  }
  const chunks: BlobPart[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw remoteCopySizeError();
      const chunk = new Uint8Array(value.byteLength);
      chunk.set(value);
      chunks.push(chunk);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  return new Blob(chunks, {
    type: normalizedMimeType(response.headers.get('content-type') ?? ''),
  });
}

function remoteCopySizeError(): Error {
  return new Error('Images over 8 MiB cannot be copied in Remote yet. Copy it on your laptop.');
}

const MAX_COPY_DIMENSION = 8192;
const MAX_COPY_PIXELS = 40_000_000;

function assertPixelBounds(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_COPY_DIMENSION ||
    height > MAX_COPY_DIMENSION ||
    width * height > MAX_COPY_PIXELS
  )
    throw new Error('This image is too large to copy safely in Remote.');
}

function assertBrowserImageDimensions(
  buffer: ArrayBuffer,
  mime: string,
): { width: number; height: number } {
  const dimensions = browserImageDimensions(buffer, mime);
  if (!dimensions) throw new Error('This image format cannot be copied safely in Remote.');
  assertPixelBounds(dimensions.width, dimensions.height);
  return dimensions;
}

async function rasterizeImage(
  source: Blob,
  mime: string,
  dimensions: { width: number; height: number },
): Promise<Blob> {
  if (mime === 'image/svg+xml') return rasterizeSvgImage(source, dimensions);
  const bitmap = await createImageBitmap(source);
  try {
    assertPixelBounds(bitmap.width, bitmap.height);
    return await drawImageToPng(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

async function rasterizeSvgImage(
  source: Blob,
  dimensions: { width: number; height: number },
): Promise<Blob> {
  const objectUrl = URL.createObjectURL(source);
  try {
    const image = await loadImageElement(objectUrl);
    assertPixelBounds(image.naturalWidth, image.naturalHeight);
    return await drawImageToPng(image, dimensions.width, dimensions.height);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      resolve(image);
    };
    image.onerror = () => {
      reject(new Error('This SVG image could not be decoded for copying.'));
    };
    image.src = src;
  });
}

async function drawImageToPng(
  image: HTMLImageElement | ImageBitmap,
  width: number,
  height: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot prepare images for copying.');
  context.drawImage(image, 0, 0, width, height);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('This image could not be converted for copying.'));
    }, 'image/png');
  });
}

function asciiTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function pngDimensions(
  view: DataView,
  byteLength: number,
): { width: number; height: number } | null {
  if (byteLength < 33) return null;
  for (const [index, byte] of PNG_SIGNATURE.entries()) {
    if (view.getUint8(index) !== byte) return null;
  }
  if (view.getUint32(8) !== 13 || asciiTag(view, 12) !== 'IHDR') return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function browserImageDimensions(
  buffer: ArrayBuffer,
  mime: string,
): { width: number; height: number } | null {
  const view = new DataView(buffer);
  const byteLength = buffer.byteLength;
  if (mime === 'image/png') return pngDimensions(view, byteLength);
  if (mime === 'image/gif' && byteLength >= 10)
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (mime === 'image/bmp') return bmpDimensions(view, byteLength);
  if (mime === 'image/jpeg') return jpegDimensions(view);
  if (mime === 'image/webp') return webpDimensions(view, byteLength);
  if (mime === 'image/svg+xml') return svgDimensions(buffer);
  return null;
}

function jpegDimensions(view: DataView): { width: number; height: number } | null {
  if (view.byteLength < 2 || view.getUint8(0) !== 0xff || view.getUint8(1) !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const segment = jpegMarker(view, offset);
    if (!segment) return null;
    if (segment.marker === 0xda || segment.marker === 0xd9) return null;
    offset = segment.offset;
    if (isStandaloneJpegMarker(segment.marker)) continue;
    if (offset + 2 > view.byteLength) return null;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) return null;
    const dimensions = jpegFrameDimensions(view, offset, length, segment.marker);
    if (dimensions) return dimensions;
    offset += length;
  }
  return null;
}

function jpegMarker(view: DataView, offset: number): { marker: number; offset: number } | null {
  if (view.getUint8(offset) !== 0xff) return null;
  while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset += 1;
  if (offset >= view.byteLength) return null;
  return { marker: view.getUint8(offset), offset: offset + 1 };
}

function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

function jpegFrameDimensions(
  view: DataView,
  offset: number,
  length: number,
  marker: number,
): { width: number; height: number } | null {
  const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
  if (!isFrame || length < 7) return null;
  return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
}

const MAX_SVG_PROBE_BYTES = 64 * 1024;

function bmpDimensions(
  view: DataView,
  byteLength: number,
): { width: number; height: number } | null {
  if (byteLength < 26 || view.getUint8(0) !== 0x42 || view.getUint8(1) !== 0x4d) return null;
  const headerSize = view.getUint32(14, true);
  if (headerSize === 12)
    return { width: view.getUint16(18, true), height: view.getUint16(20, true) };
  if (headerSize < 40) return null;
  return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
}

function svgDimensions(buffer: ArrayBuffer): { width: number; height: number } | null {
  const text = new TextDecoder().decode(
    buffer.slice(0, Math.min(buffer.byteLength, MAX_SVG_PROBE_BYTES)),
  );
  const document = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = document.documentElement;
  if (!(root instanceof SVGSVGElement)) return null;
  const width = svgLength(root.getAttribute('width'));
  const height = svgLength(root.getAttribute('height'));
  if (width !== null && height !== null)
    return { width: Math.ceil(width), height: Math.ceil(height) };
  const match = /^\s*(-?[\d.]+)\s+(-?[\d.]+)\s+([\d.]+)\s+([\d.]+)\s*$/.exec(
    root.getAttribute('viewBox') ?? '',
  );
  if (!match) return null;
  const viewBoxWidth = Number(match[3]);
  const viewBoxHeight = Number(match[4]);
  if (!Number.isFinite(viewBoxWidth) || !Number.isFinite(viewBoxHeight)) return null;
  return { width: Math.ceil(viewBoxWidth), height: Math.ceil(viewBoxHeight) };
}

function svgLength(value: string | null): number | null {
  if (value === null) return null;
  const match = /^\s*([\d.]+)(?:px)?\s*$/.exec(value);
  if (!match) return null;
  const length = Number(match[1]);
  return Number.isFinite(length) ? length : null;
}

function webpDimensions(
  view: DataView,
  byteLength: number,
): { width: number; height: number } | null {
  if (byteLength < 12 || asciiTag(view, 0) !== 'RIFF' || asciiTag(view, 8) !== 'WEBP') return null;
  const end = view.getUint32(4, true) + 8;
  if (end > byteLength) return null;
  let offset = 12;
  while (offset + 8 <= end) {
    const chunk = asciiTag(view, offset);
    const length = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + length > end) return null;
    if (chunk === 'VP8X' && length >= 10)
      return {
        width:
          view.getUint8(body + 4) +
          (view.getUint8(body + 5) << 8) +
          (view.getUint8(body + 6) << 16) +
          1,
        height:
          view.getUint8(body + 7) +
          (view.getUint8(body + 8) << 8) +
          (view.getUint8(body + 9) << 16) +
          1,
      };
    if (chunk === 'VP8L' && length >= 5 && view.getUint8(body) === 0x2f) {
      const dimensions = view.getUint32(body + 1, true);
      return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && length >= 10)
      return {
        width: view.getUint16(body + 6, true) & 0x3fff,
        height: view.getUint16(body + 8, true) & 0x3fff,
      };
    offset = body + length + (length % 2);
  }
  return null;
}
