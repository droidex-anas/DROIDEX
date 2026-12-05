import assert from 'node:assert/strict';
import test from 'node:test';

import { harness } from '../testing/projectServiceHarness.js';
import { registerProjectServiceLoader, requireProjectService } from './service.js';

test('a failed lazy project service open retries on the next demand', async (t) => {
  const h = await harness(t, [], false);
  let attempts = 0;
  registerProjectServiceLoader(() => {
    attempts += 1;
    return attempts === 1 ? Promise.reject(new Error('open failed')) : Promise.resolve(h.projects);
  });

  await assert.rejects(requireProjectService(), /open failed/);
  assert.equal(await requireProjectService(), h.projects);
  assert.equal(attempts, 2);
});
