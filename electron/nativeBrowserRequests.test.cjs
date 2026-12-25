const test = require('node:test');
const assert = require('node:assert/strict');
const { createNativeBrowserRequests } = require('./nativeBrowserRequests.cjs');

test('taking the page drops what the agent waits for or has under way, and the user waits for none of it', async () => {
  const ran = [];
  let paint;
  let read;
  const manager = {
    during: (_id, _request, run) => run(),
    waitForPaint: () => new Promise((resolve) => (paint = resolve)),
    handOver: () => ({ url: 'https://example.com/' }),
    waitForPage: async () => {},
    abandonWork() {},
    nextLoad: async () => undefined,
    reload: async () => ran.push('reload'),
    runAgentAction: async ({ action }) => {
      ran.push(action);
      if (action === 'readPage') await new Promise((resolve) => (read = resolve));
      return { ok: true, snapshot: { url: 'https://example.com/', scroll: { x: 0, y: 0 } } };
    },
  };
  const requests = createNativeBrowserRequests({ manager, notifyRenderer() {} });
  const ask = async (action) => {
    let answer;
    const request = { requestId: action, appSessionId: 'chat', browserSessionId: 'page', action };
    const message = { type: 'browser.request', id: action, request };
    await requests.handle(
      message,
      (reply) => (answer = reply.result),
      () => false,
    );
    return answer;
  };

  // The click waits for the woken page to paint, the script behind it.
  const agents = [ask('click'), ask('evaluate'), ask('readPage')];
  await new Promise(setImmediate);
  assert.deepEqual((await ask('handOver')).address, { url: 'https://example.com/' });
  assert.equal((await ask('reload')).ok, true);

  paint();
  read();
  for (const { error } of await Promise.all(agents)) assert.match(error, /changed hands/);
  assert.deepEqual(ran, ['readPage', 'reload', 'snapshot']);
});
