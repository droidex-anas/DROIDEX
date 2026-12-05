import assert from 'node:assert/strict';
import test from 'node:test';
import { copyImage } from './copyImage';

test('copyImage refuses honestly when no platform image clipboard is available', async () => {
  await assert.rejects(() => copyImage('data:image/png;base64,AA'), /desktop app/);
});
