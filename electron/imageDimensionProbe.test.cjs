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
