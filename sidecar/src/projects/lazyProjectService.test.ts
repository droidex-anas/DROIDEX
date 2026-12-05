import assert from 'node:assert/strict';
import test from 'node:test';

import { LazyProjectService } from './lazyProjectService.js';
import { deferred, drain, harness, input, summary } from '../testing/projectServiceHarness.js';

test('a service first loaded after READY starts project delivery when history becomes ready', async (t) => {
  const h = await harness(t, [], false);
  const history = deferred();
  const loader = new LazyProjectService({
    open: () => Promise.resolve(h.projects),
    onOpenError: (error) => {
      throw error;
    },
    onHistoryError: (error) => {
      throw error;
    },
    isShuttingDown: () => false,
  });
  loader.startHistoryReady(history.promise);
  const projects = await loader.load();

  h.sessions.set('ordinary', summary('ordinary'));
  h.state.capacity = 'busy';
  const queued = await projects.spawn('ordinary', input);
  assert.equal(queued.delivery, 'queued');
  assert.equal(h.launched.length, 0);

  h.state.capacity = 'free';
  history.resolve();
  await drain();

  assert.equal(h.launched.length, 1);
  assert.equal(h.sessions.has(queued.appSessionId), true);
});

test('a failed project open clears its cached promise so the next demand retries', async (t) => {
  const h = await harness(t, [], false);
  const errors: unknown[] = [];
  let attempts = 0;
  const loader = new LazyProjectService({
    open: () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error('import failed'))
        : Promise.resolve(h.projects);
    },
    onOpenError: (error) => errors.push(error),
    onHistoryError: (error) => {
      throw error;
    },
    isShuttingDown: () => false,
  });

  await assert.rejects(loader.load(), /import failed/);
  assert.equal(errors.length, 1);
  assert.equal(await loader.load(), h.projects);
  assert.equal(attempts, 2);
});

test('a service opened during shutdown closes before history delivery is wired', async (t) => {
  const h = await harness(t, [], false);
  const history = deferred();
  let shuttingDown = false;
  let historyReadyCalls = 0;
  const historyReady = h.projects.historyReady.bind(h.projects);
  h.projects.historyReady = () => {
    historyReadyCalls += 1;
    historyReady();
  };
  const loader = new LazyProjectService({
    open: async () => {
      shuttingDown = true;
      return h.projects;
    },
    onOpenError: (error) => {
      throw error;
    },
    onHistoryError: (error) => {
      throw error;
    },
    isShuttingDown: () => shuttingDown,
  });
  loader.startHistoryReady(history.promise);

  await loader.load();
  history.resolve();
  await drain();

  assert.equal(historyReadyCalls, 0);
});
