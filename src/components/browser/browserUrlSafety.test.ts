import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BROWSER_URL, safeBrowserUrl } from './browserUrlSafety';

test('safeBrowserUrl keeps the host app out of the browser pane', () => {
  assert.equal(
    safeBrowserUrl('http://127.0.0.1:1427/', 'http://127.0.0.1:1427'),
    DEFAULT_BROWSER_URL,
  );
  assert.equal(
    safeBrowserUrl('http://localhost:1427/settings', 'http://127.0.0.1:1427'),
    DEFAULT_BROWSER_URL,
  );
  assert.equal(safeBrowserUrl('127.0.0.1:3000', 'http://127.0.0.1:1427'), 'http://127.0.0.1:3000');
  assert.equal(safeBrowserUrl('localhost:3000', 'http://127.0.0.1:1427'), 'http://localhost:3000');
  // Chromium internal error pages are dropped too.
  assert.equal(
    safeBrowserUrl('chrome-error://chromewebdata/', 'http://127.0.0.1:1427'),
    DEFAULT_BROWSER_URL,
  );
});
