const test = require('node:test');
const assert = require('node:assert/strict');
const { probeImageDimensions } = require('./imageDimensionProbe.cjs');

test('PNG and JPEG probes reject forged headers before reading dimensions', () => {
  const forgedPng = Buffer.alloc(33);
  forgedPng.writeUInt32BE(13, 8);
  forgedPng.write('IHDR', 12, 'ascii');
  forgedPng.writeUInt32BE(2, 16);
  forgedPng.writeUInt32BE(2, 20);
  assert.equal(probeImageDimensions(forgedPng, 'image/png'), null);

  const forgedJpeg = Buffer.from([0, 0, 0xff, 0xc0, 0, 8, 8, 0, 2, 0, 2]);
  assert.equal(probeImageDimensions(forgedJpeg, 'image/jpeg'), null);
});

test('the BMP probe reads OS/2 core headers separately from Windows headers', () => {
  const core = Buffer.alloc(26);
  core.write('BM', 0, 'ascii');
  core.writeUInt32LE(12, 14);
  core.writeUInt16LE(3, 18);
  core.writeUInt16LE(2, 20);
  assert.deepEqual(probeImageDimensions(core, 'image/bmp'), { width: 3, height: 2 });

  core.writeUInt32LE(11, 14);
  assert.equal(probeImageDimensions(core, 'image/bmp'), null);
});
