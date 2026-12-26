import assert from 'node:assert/strict';
import test from 'node:test';

import { toolResultParts } from './toolResultImages.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');

test('every harness shape of an image block is the same picture', () => {
  const mcp = toolResultParts([{ type: 'image', data: JPEG, mimeType: 'image/jpeg' }]);
  const api = toolResultParts([
    { type: 'image', source: { type: 'base64', data: JPEG, media_type: 'image/jpeg' } },
  ]);
  const droid = toolResultParts([
    { type: 'image', source: { type: 'base64', data: JPEG, mediaType: 'image/jpeg' } },
  ]);
  assert.deepEqual(droid.images, mcp.images);
  const codex = toolResultParts([
    { type: 'inputText', text: 'Done.' },
    { type: 'inputImage', imageUrl: `data:image/jpeg;base64,${JPEG}` },
  ]);
  assert.deepEqual(api.images, mcp.images);
  assert.deepEqual(codex, { text: 'Done.', images: mcp.images });
  assert.deepEqual(
    toolResultParts([
      { type: 'input_text', text: 'Done.' },
      { type: 'input_image', image_url: `data:image/jpeg;base64,${JPEG}` },
    ]),
    codex,
  );
});

test('an image the app cannot save is one plain line, never its bytes', () => {
  const unshown = { text: 'An image this build cannot show.' };
  // Bytes that are not a picture, whatever the block calls them.
  const notAnImage = Buffer.from('not a picture').toString('base64');
  assert.deepEqual(
    toolResultParts([{ type: 'image', data: notAnImage, mimeType: 'image/png' }]),
    unshown,
  );
  // An image block with nothing in it is still an image, not text.
  assert.deepEqual(toolResultParts([{ type: 'image' }]), unshown);
  assert.deepEqual(toolResultParts([{ type: 'input_image', file_id: 'opaque-image' }]), unshown);
});
