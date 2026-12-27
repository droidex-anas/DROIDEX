import assert from 'node:assert/strict';
import test from 'node:test';

import { isDurableAttachmentPath } from './fileKind';

test('durable attachment detection requires the object-store path shape', () => {
  const hash = `${'a'.repeat(64)}.png`;
  assert.equal(isDurableAttachmentPath(`/home/u/chat-attachments/objects/${hash}`), true);
  assert.equal(isDurableAttachmentPath(`C:\\u\\chat-attachments\\objects\\${hash}`), true);
  assert.equal(isDurableAttachmentPath(`/workspace/${hash}`), false);
  assert.equal(isDurableAttachmentPath(`/workspace/chat-attachments/other/${hash}`), false);
});
