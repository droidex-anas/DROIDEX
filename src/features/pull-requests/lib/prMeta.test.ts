import assert from 'node:assert/strict';
import test from 'node:test';

import type { PrCheck } from '../../../types/vcs';
import { checksBadge, checksSummary } from '../../../lib/github';

const check = (bucket: string): PrCheck => ({
  name: bucket,
  workflow: null,
  bucket,
  state: '',
  description: '',
  link: null,
  startedAt: null,
  completedAt: null,
});

test('check badges are green only when every check passed', () => {
  const cases: [string[], ReturnType<typeof checksBadge>][] = [
    [['pass', 'pass', 'pass'], { label: '3/3 passed', tone: 'success' }],
    [['skipping', 'skipping', 'skipping'], { label: '3 skipped', tone: 'neutral' }],
    [['pass', 'skipping', 'skipping'], { label: '1/3 passed', tone: 'neutral' }],
    [['neutral', 'neutral'], { label: '2 neutral', tone: 'neutral' }],
    [['mystery'], { label: '1 unknown', tone: 'neutral' }],
    [[], null],
  ];
  for (const [buckets, badge] of cases) {
    assert.deepEqual(checksBadge(checksSummary(buckets.map(check))), badge, buckets.join(','));
  }
});
