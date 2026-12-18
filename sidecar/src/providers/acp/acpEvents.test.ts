import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { AcpEvents, DEVIN_EVENTS_CONFIG } from './acpEvents.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString(
  'base64',
);

test('a picture an ACP tool returned is saved beside its result, never as text', () => {
  const events = new AcpEvents(DEVIN_EVENTS_CONFIG, 'app', 'session');
  const [, result] = events.map({
    sessionId: 'session',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'image', data: PNG, mimeType: 'image/png' } }],
      rawOutput: 'Could not finish exporting the chart.',
    },
  });
  assert.equal(result.transcript?.kind, 'tool_result');
  assert.equal(result.transcript.text, 'Could not finish exporting the chart.');
  const images = result.transcript.images ?? [];
  assert.equal(images.length, 1);
  assert.equal(readFileSync(images[0]).toString('base64'), PNG);
});
