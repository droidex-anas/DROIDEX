import assert from 'node:assert/strict';
import test from 'node:test';

import {
  nextWiderSearchTimeRange,
  readSidebarSearchTimeRange,
  SIDEBAR_SEARCH_TIME_RANGE_STORAGE_KEY,
  sidebarSearchMinTs,
  writeSidebarSearchTimeRange,
} from './sidebarSearchTimeRange';

test('sidebar search time range defaults to 7d, remembers last choice, and widens 7d -> 30d -> all', (t) => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: fakeStorage,
  });
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  assert.equal(readSidebarSearchTimeRange(), '7d');

  writeSidebarSearchTimeRange('30d');
  assert.equal(store.get(SIDEBAR_SEARCH_TIME_RANGE_STORAGE_KEY), '30d');
  assert.equal(readSidebarSearchTimeRange(), '30d');

  store.set(SIDEBAR_SEARCH_TIME_RANGE_STORAGE_KEY, 'corrupt-value');
  assert.equal(readSidebarSearchTimeRange(), '7d');

  const now = 1_750_000_000_000;
  const DAY_MS = 24 * 60 * 60 * 1_000;
  assert.equal(sidebarSearchMinTs('7d', now), now - 7 * DAY_MS);
  assert.equal(sidebarSearchMinTs('30d', now), now - 30 * DAY_MS);
  assert.equal(sidebarSearchMinTs('all', now), undefined);

  assert.deepEqual(nextWiderSearchTimeRange('7d'), { range: '30d', label: 'Search 30 days' });
  assert.deepEqual(nextWiderSearchTimeRange('30d'), { range: 'all', label: 'Search all time' });
  assert.equal(nextWiderSearchTimeRange('all'), null);
});
