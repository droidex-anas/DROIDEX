const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const { thumbnailForImage } = require('./imageThumbnails.cjs');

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

test('oversized pixel dimensions fall back before any raster decode', async (t) => {
  const { cacheDir, data, filePath } = fixture(t);
  data.writeUInt32BE(8193, 16);
  fs.writeFileSync(filePath, data);
  assert.equal(
    await thumbnailForImage({ filePath, mime: 'image/png', data, width: 128, cacheDir }),
    null,
  );
});
