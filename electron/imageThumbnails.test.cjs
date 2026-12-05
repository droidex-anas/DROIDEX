const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const { readImageForRequest, thumbnailForImage } = require('./imageThumbnails.cjs');

function pngBuffer(width, height) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = width > 512 ? '#336699' : '#993366';
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thumbs-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'source.png');
  const data = pngBuffer(1024, 512);
  fs.writeFileSync(filePath, data);
  return { cacheDir: path.join(dir, 'thumbs'), data, filePath };
}

test('thumbnailForImage caches a bounded PNG derivative by immutable hash', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  const first = await thumbnailForImage({
    filePath,
    mime: 'image/png',
    data,
    width: 128,
    cacheDir,
    immutableHash: 'a'.repeat(64),
  });
  assert.equal(first.mime, 'image/png');
  assert.ok(first.data.length < data.length);
  assert.ok(fs.readdirSync(cacheDir).some((name) => name.startsWith(`${'a'.repeat(64)}-w128`)));

  fs.writeFileSync(filePath, pngBuffer(2048, 1024));
  const second = await thumbnailForImage({
    filePath,
    mime: 'image/png',
    data,
    width: 128,
    cacheDir,
    immutableHash: 'a'.repeat(64),
  });
  assert.deepEqual(second.data, first.data, 'immutable objects are keyed only by content hash');
});

test('a 768 pixel derivative is available for retina card previews', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  const result = await thumbnailForImage({
    filePath,
    mime: 'image/png',
    data,
    width: 768,
    cacheDir,
    immutableHash: 'c'.repeat(64),
  });
  assert.equal(result.mime, 'image/png');
  assert.ok(fs.readdirSync(cacheDir).includes(`${'c'.repeat(64)}-w768.png`));

  const served = await readImageForRequest(`droidex-img:?p=${encodeURIComponent(filePath)}&w=768`, {
    cacheDir,
    immutableHashForPath: () => 'c'.repeat(64),
    maxBytes: 8 * 1024 * 1024,
  });
  assert.equal(served.thumbnail, true);
  assert.deepEqual(served.data, result.data);
});

test('mutable files are keyed by their current source bytes', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  const first = await thumbnailForImage({
    filePath,
    mime: 'image/png',
    data,
    width: 128,
    cacheDir,
  });
  const replacement = pngBuffer(512, 256);
  fs.writeFileSync(filePath, replacement);
  const stat = fs.statSync(filePath);
  fs.utimesSync(filePath, stat.atime, new Date(stat.mtimeMs + 2000));
  const second = await thumbnailForImage({
    filePath,
    mime: 'image/png',
    data: replacement,
    width: 128,
    cacheDir,
  });
  assert.notDeepEqual(second.data, first.data);
});

test('SVG and already-small or unsupported rasters fall back to the original', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  assert.equal(
    await thumbnailForImage({ filePath, mime: 'image/svg+xml', data, width: 128, cacheDir }),
    null,
  );
  const small = pngBuffer(64, 64);
  fs.writeFileSync(filePath, small);
  assert.equal(
    await thumbnailForImage({ filePath, mime: 'image/png', data: small, width: 128, cacheDir }),
    null,
  );
  assert.equal(
    await thumbnailForImage({
      filePath,
      mime: 'image/png',
      data: Buffer.from('broken'),
      width: 128,
      cacheDir,
    }),
    null,
  );
});

test('oversized pixel dimensions fall back before any raster decode', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  data.writeUInt32BE(8193, 16);
  fs.writeFileSync(filePath, data);
  assert.equal(
    await thumbnailForImage({ filePath, mime: 'image/png', data, width: 128, cacheDir }),
    null,
  );
});

test('an unusable thumbnail cache falls back to the readable original', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  fs.writeFileSync(cacheDir, 'not a directory');
  const url = `droidex-img:?p=${encodeURIComponent(filePath)}&w=128`;
  const result = await readImageForRequest(url, {
    cacheDir,
    immutableHashForPath: () => null,
    maxBytes: 8 * 1024 * 1024,
  });
  assert.equal(result.mime, 'image/png');
  assert.equal(result.thumbnail, false);
  assert.deepEqual(result.data, data);
});
