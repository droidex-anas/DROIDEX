import assert from 'node:assert/strict';
import test from 'node:test';
import { ciPhase } from './prNews.js';
import type { PrSnapshot } from './prSnapshot.js';

test('old green checks do not finish a PR that was only just opened', () => {
  const now = Date.UTC(2026, 11, 22, 9);
  const pr = {
    counts: { passed: 1, failed: 0, pending: 0 },
    checksMovedAt: now - 3_600_000,
    headCommittedAt: now - 3_600_000,
    createdAt: new Date(now).toISOString(),
  } as PrSnapshot;
  assert.equal(ciPhase(pr, now), 'running');
  assert.equal(ciPhase(pr, now + 45_000), 'done');
});
