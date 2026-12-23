import assert from 'node:assert/strict';
import test from 'node:test';

import { attachmentDisplayName, fileKindInfo, isDurableAttachmentPath } from './fileKind';

test('fileKindInfo classifies by extension before MIME, and attachment names drop folders and the temp-store prefix', () => {
  assert.equal(fileKindInfo('notes.pdf').kind, 'pdf');
  assert.equal(fileKindInfo('notes.pdf').label, 'PDF');
  assert.equal(fileKindInfo('blob', 'application/pdf').kind, 'pdf');

  assert.equal(attachmentDisplayName('C:\\Users\\anas\\Q4 plan.pdf'), 'Q4 plan.pdf');
  assert.equal(attachmentDisplayName('/tmp/attachments/Q4 plan.pdf'), 'Q4 plan.pdf');

  assert.equal(
    attachmentDisplayName('/tmp/attachments/file-1756800000000-deadbeef-report.pdf'),
    'report.pdf',
  );
  assert.equal(
    attachmentDisplayName(
      '/data/automation-attachments/565322f9-2200-4ae9-8593-c90872b9050f--Q4-plan.pdf',
    ),
    'Q4-plan.pdf',
  );
  assert.equal(
    attachmentDisplayName('file-1756800000000-deadbeef-'),
    'file-1756800000000-deadbeef-',
  );
});

test('durable attachment detection requires the object-store path shape', () => {
  const hash = `${'a'.repeat(64)}.png`;
  assert.equal(isDurableAttachmentPath(`/home/u/chat-attachments/objects/${hash}`), true);
  assert.equal(isDurableAttachmentPath(`C:\\u\\chat-attachments\\objects\\${hash}`), true);
  assert.equal(isDurableAttachmentPath(`/workspace/${hash}`), false);
  assert.equal(isDurableAttachmentPath(`/workspace/chat-attachments/other/${hash}`), false);
});
