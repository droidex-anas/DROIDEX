import assert from 'node:assert/strict';
import test from 'node:test';

import { BACKLOG_ID_MAX, prBacklogId, sanitizePersistedPrBacklog } from './prBacklog';

test('prBacklogId prefers the GitHub repository and falls back to a comparable folder', () => {
  assert.equal(
    prBacklogId({
      cwd: '/repos/clinic',
      number: 12,
      url: 'https://github.com/EvilFps/dr-koshley-skin-clinic/pull/12',
    }),
    'evilfps/dr-koshley-skin-clinic#12',
  );
  assert.equal(prBacklogId({ cwd: 'C:\\Repos\\App', number: 4 }), 'c:/repos/app#4');
});

test('a long workspace path stays a stable bounded id', () => {
  const left = `/${'a'.repeat(BACKLOG_ID_MAX)}`;
  const right = `/${'b'.repeat(BACKLOG_ID_MAX)}`;
  const leftId = prBacklogId({ cwd: left, number: 9 });
  assert.ok(leftId.length <= BACKLOG_ID_MAX);
  assert.equal(leftId, prBacklogId({ cwd: left, number: 9 }));
  assert.notEqual(leftId, prBacklogId({ cwd: right, number: 9 }));
  assert.deepEqual(sanitizePersistedPrBacklog([leftId]), [leftId]);
});
