const test = require('node:test');
const assert = require('node:assert');

const { runWithWebContentsDebugger, releaseBrowserFocus } = require('./nativeBrowserEmulation.cjs');

function createContents() {
  const calls = [];
  let attached = false;
  return {
    calls,
    isDestroyed: () => false,
    debugger: {
      isAttached: () => attached,
      attach(version) {
        attached = true;
        calls.push(['attach', version]);
      },
      async sendCommand(method, params) {
        calls.push(['sendCommand', method, params]);
        return {};
      },
    },
  };
}

test('debugger operations are serialized and reuse one attachment', async () => {
  const contents = createContents();
  let releaseFirst;
  const firstBlocked = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let markFirstStarted;
  const firstStarted = new Promise((resolve) => {
    markFirstStarted = resolve;
  });

  const first = runWithWebContentsDebugger(contents, async () => {
    contents.calls.push(['first-start']);
    markFirstStarted();
    await firstBlocked;
    contents.calls.push(['first-end']);
  });
  const second = runWithWebContentsDebugger(contents, async () => {
    contents.calls.push(['second']);
  });

  await firstStarted;
  const attach = [
    ['attach', '1.3'],
    ['sendCommand', 'Emulation.setFocusEmulationEnabled', { enabled: true }],
  ];
  assert.deepEqual(contents.calls, [...attach, ['first-start']]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(contents.calls, [...attach, ['first-start'], ['first-end'], ['second']]);
});

test('releasing a page cancels queued input and revokes the active gesture immediately', async () => {
  const contents = createContents();
  const active = runWithWebContentsDebugger(contents, async (_, holding) => {
    assert.equal(holding(), true);
    await releaseBrowserFocus(contents);
    assert.equal(holding(), false);
    assert.deepEqual(contents.calls.at(-1), [
      'sendCommand',
      'Emulation.setFocusEmulationEnabled',
      { enabled: false },
    ]);
  });
  const queued = runWithWebContentsDebugger(contents, () => assert.fail('input after release'));
  await Promise.all([active, queued]);
});
