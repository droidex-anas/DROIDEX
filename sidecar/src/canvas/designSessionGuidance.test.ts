import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESIGN_CANVAS_MCP_INSTRUCTIONS,
  DESIGN_SESSION_GUIDANCE,
} from './designSessionGuidance.js';

test('the Design brief and its MCP instructions stay within what every turn can afford', () => {
  // Both ride every Design turn, so each paragraph added is paid for on every request.
  assert.ok(Buffer.byteLength(DESIGN_SESSION_GUIDANCE) <= 13.7 * 1024);
  assert.ok(Buffer.byteLength(DESIGN_CANVAS_MCP_INSTRUCTIONS) <= 5.85 * 1024);
});
