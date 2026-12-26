const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { readLocalImage } = require('./localImages.cjs');

test('readLocalImage refuses an unsupported type, a missing file, a directory, and an oversize file', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'local-images-test-'));
  const notes = path.join(dir, 'notes.txt');
  await fsp.writeFile(notes, 'text');
  const big = path.join(dir, 'big.png');
  await fsp.writeFile(big, 'pixels');
  const asDir = path.join(dir, 'weird.png');
  await fsp.mkdir(asDir);
  await assert.rejects(readLocalImage(notes), /Unsupported image type/);
  await assert.rejects(readLocalImage(path.join(dir, 'nested.png')), /ENOENT/);
  await assert.rejects(readLocalImage(asDir), /Not a regular file/);
  await assert.rejects(readLocalImage(big, { maxBytes: 2 }), /size limit/);
});
