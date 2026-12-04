const test = require('node:test');
const assert = require('node:assert/strict');
const { createCanvas } = require('@napi-rs/canvas');
const { clipboardImageFromBytes, copyImageToClipboard } = require('./imageClipboard.cjs');

function pngBuffer(width = 2, height = 2) {
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

function fakeNativeImage({ acceptBytes }) {
  return {
    createFromBuffer(bytes) {
      if (!acceptBytes(bytes))
        return { isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) };
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 2, height: 2 }),
        toBitmap: () => Buffer.alloc(2 * 2 * 4),
        bytes,
      };
    },
  };
}

test('clipboardImageFromBytes uses a directly decodable image', async () => {
  const png = pngBuffer();
  const nativeImage = fakeNativeImage({ acceptBytes: (bytes) => bytes.equals(png) });
  const image = await clipboardImageFromBytes(png, nativeImage, 'image/png');
  assert.deepEqual(image.bytes, png);
});

test('clipboardImageFromBytes PNG-converts through canvas when native decode fails', async () => {
  const png = pngBuffer();
  const nativeImage = fakeNativeImage({
    acceptBytes: (bytes) => bytes.subarray(1, 4).toString() === 'PNG',
  });
  const image = await clipboardImageFromBytes(png, nativeImage, 'image/png');
  assert.equal(image.getSize().width, 2);
});

test('clipboardImageFromBytes rejects bytes neither backend can decode', async () => {
  const nativeImage = fakeNativeImage({ acceptBytes: () => false });
  await assert.rejects(
    () => clipboardImageFromBytes(Buffer.from('not an image'), nativeImage, 'image/png'),
    /dimensions could not be verified/,
  );
});

test('clipboardImageFromBytes rejects oversized pixel dimensions before decoding', async () => {
  const png = pngBuffer(2, 2);
  png.writeUInt32BE(8193, 16);
  const nativeImage = fakeNativeImage({ acceptBytes: () => true });
  await assert.rejects(
    () => clipboardImageFromBytes(png, nativeImage, 'image/png'),
    /safe decode limit/,
  );
});

test('clipboardImageFromBytes reports AVIF as an unsupported copy format', async () => {
  const nativeImage = fakeNativeImage({ acceptBytes: () => true });
  await assert.rejects(
    () => clipboardImageFromBytes(Buffer.from('avif bytes'), nativeImage, 'image/avif'),
    /cannot be copied/,
  );
});

test('copyImageToClipboard strips derivative width so native copy reads original pixels', async () => {
  const png = pngBuffer();
  const nativeImage = fakeNativeImage({ acceptBytes: () => true });
  const written = [];
  const requested = [];
  await copyImageToClipboard('droidex-img:?p=%2Ftmp%2Fimage.png&w=128', {
    nativeImage,
    clipboard: { writeImage: (image) => written.push(image) },
    sessionFetch: async (url) => {
      requested.push(url);
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    },
  });
  assert.deepEqual(requested, ['droidex-img:?p=%2Ftmp%2Fimage.png']);
  assert.equal(written.length, 1);
});
