/**
 * Clipboard conversion for images already displayed in the app. Only the URL
 * crosses IPC; bytes are fetched and decoded in main, bounded by the same cap
 * as image download.
 *
 * Kept free of require('electron') so conversion can be unit-tested with fakes.
 */

const imageSave = require('./imageSave.cjs');
const { assertImageDimensions, withinImageBounds } = require('./imageDimensionProbe.cjs');

function validNativeImage(image) {
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize();
  if (width < 1 || height < 1) return null;
  if (!withinImageBounds({ width, height })) return null;
  // Force pixel decode: a valid container header is not proof Chromium can put
  // meaningful pixels on the clipboard.
  if (image.toBitmap().length !== width * height * 4) return null;
  return image;
}

async function decodeWithCanvas(data, nativeImage) {
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  const decoded = await loadImage(data);
  if (!withinImageBounds({ width: decoded.width, height: decoded.height }))
    throw new Error('Image dimensions exceed the safe decode limit');
  const canvas = createCanvas(decoded.width, decoded.height);
  canvas.getContext('2d').drawImage(decoded, 0, 0);
  return validNativeImage(nativeImage.createFromBuffer(canvas.toBuffer('image/png')));
}

async function clipboardImageFromBytes(data, nativeImage, mime) {
  if (mime === 'image/avif') throw new Error('This image format cannot be copied');
  assertImageDimensions(data, mime);
  const direct = validNativeImage(nativeImage.createFromBuffer(data));
  if (direct) return direct;
  try {
    const converted = await decodeWithCanvas(data, nativeImage);
    if (converted) return converted;
  } catch {
    // Fall through to the honest unsupported-image error below.
  }
  throw new Error('This image format cannot be copied');
}

function originalImageUrl(url) {
  if (!url.startsWith('droidex-img:')) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('w');
    return parsed.toString();
  } catch {
    return url;
  }
}

async function copyImageToClipboard(url, { nativeImage, clipboard, ClipboardItem, sessionFetch }) {
  const protocol = imageSave.saveableImageProtocol(url);
  const originalUrl = originalImageUrl(url);
  const signal = AbortSignal.timeout(30_000);
  const response =
    protocol === 'data:'
      ? await fetch(originalUrl, { signal })
      : await sessionFetch(originalUrl, { signal });
  const { data, mime } = await imageSave.readImageResponse(response);
  const image = await clipboardImageFromBytes(data, nativeImage, mime);
  const png = new Blob([image.toPNG()], { type: 'image/png' });
  await clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

module.exports = { clipboardImageFromBytes, copyImageToClipboard };
