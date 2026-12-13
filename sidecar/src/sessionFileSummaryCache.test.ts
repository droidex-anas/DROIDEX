import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseCachedSessionSummary,
  serializeCachedSessionSummary,
  SESSION_FILE_SUMMARY_CACHE_VERSION,
} from './sessionFileSummaryCache.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

test('cached session summaries accept the complete canonical contract', () => {
  const value = sessionSummary({
    cwd: '/repo',
    tokensIn: 1,
    tokensOut: 2,
    contextTokens: 3,
    droidProfile: 'alt',
  });
  assert.deepEqual(parseCachedSessionSummary(serializeCachedSessionSummary(value)), value);
});

test('cached session summaries reject malformed required arrays, discriminants and inherited keys', () => {
  for (const invalid of [
    { ...sessionSummary(), features: undefined },
    { ...sessionSummary(), phase: 'sleeping' },
    { ...sessionSummary(), reasoningEffort: 'extreme' },
    { ...sessionSummary(), contextAccuracy: 'guessed' },
    { ...sessionSummary(), workspaceKind: 'repository' },
    { ...sessionSummary(), droidProfile: 'other' },
    // Rebuilt from its file, which reads a Codex thread of the toolkit before v2 as 'none'.
    { ...sessionSummary(), canvasTools: 'at_start' },
    // An inherited Object.prototype key is not a reasoning effort.
    { ...sessionSummary(), reasoningEffort: 'toString' },
  ]) {
    assert.equal(
      parseCachedSessionSummary(
        JSON.stringify({ cacheVersion: SESSION_FILE_SUMMARY_CACHE_VERSION, summary: invalid }),
      ),
      undefined,
    );
  }
});

test('a valid summary cached by an older DROIDEX is dropped so its row is rebuilt', () => {
  assert.equal(
    parseCachedSessionSummary(
      JSON.stringify({
        cacheVersion: SESSION_FILE_SUMMARY_CACHE_VERSION - 1,
        summary: sessionSummary(),
      }),
    ),
    undefined,
  );
});

test('only SQL NULL represents an intentionally excluded session summary', () => {
  assert.equal(parseCachedSessionSummary(null), null);
  for (const corruptValue of [undefined, 1, new Uint8Array([1, 2, 3]), {}]) {
    assert.equal(parseCachedSessionSummary(corruptValue), undefined);
  }
});
