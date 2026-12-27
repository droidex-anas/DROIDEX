const test = require('node:test');
const assert = require('node:assert/strict');

const { readImageResponse, saveableImageProtocol } = require('./imageSave.cjs');

test('saveableImageProtocol accepts the schemes the viewers display and refuses the rest', () => {
  assert.equal(saveableImageProtocol('droidex-img://local/?p=%2Ftmp%2Fa.png'), 'droidex-img:');
  assert.equal(saveableImageProtocol('data:image/png;base64,AAAA'), 'data:');
  assert.equal(saveableImageProtocol('https://example.com/a.png'), 'https:');

  assert.throws(() => saveableImageProtocol('file:///etc/passwd'), /Cannot save/);
  assert.throws(() => saveableImageProtocol('droidex-favicon://example.com'), /Cannot save/);
  assert.throws(() => saveableImageProtocol('not a url'));
});

test('readImageResponse stops reading a body with no length as soon as it passes the cap', async () => {
  let chunksPulled = 0;
  let cancelled = false;
  const endless = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(4));
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(endless, { headers: { 'content-type': 'image/png' } });

  await assert.rejects(readImageResponse(response, 10), /size limit/);
  assert.equal(cancelled, true);
  assert.ok(chunksPulled <= 4, `read ${String(chunksPulled)} chunks past a 10-byte cap`);
});
