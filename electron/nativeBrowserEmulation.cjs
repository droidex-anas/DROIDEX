const debuggerOperations = new WeakMap();
const closing = new WeakSet();

async function releaseBrowserFocus(contents) {
  if (!contents || contents.isDestroyed() || closing.has(contents)) return;
  closing.add(contents);
  const dbg = contents.debugger;
  if (!dbg?.isAttached()) return;
  // Send before frame destruction, even if another debugger command is stalled.
  // Blink otherwise restores focus while detaching the already torn-down frame.
  let timer;
  try {
    await Promise.race([
      dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }),
      // A hung renderer must still be removable.
      new Promise((resolve) => {
        timer = setTimeout(resolve, 500);
      }),
    ]);
  } catch (error) {
    if (!contents.isDestroyed() && dbg.isAttached())
      console.error('Failed to release browser focus emulation', error);
  } finally {
    clearTimeout(timer);
  }
}

// An operation stops holding the debugger once main has given up on the work
// it belongs to (the sidecar's timeout and a margin), so a stalled command
// never blocks the page for good.
const MAX_HOLD_MS = 15_000;

// One operation on a page's debugger at a time, in the order they came. An
// operation is also given `holding()`, false once the queue has moved on
// without it: one that sends input checks it first, so a command that answers
// late cannot let its gesture land among the next operation's.
function runWithWebContentsDebugger(contents, operation) {
  if (!contents || contents.isDestroyed()) return Promise.resolve(undefined);
  const previous = debuggerOperations.get(contents) ?? Promise.resolve();
  let released = false;
  const current = previous.then(async () => {
    if (contents.isDestroyed() || closing.has(contents)) return undefined;
    const dbg = contents.debugger;
    if (!dbg) throw new Error('Chromium debugger is unavailable.');
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
      // The app hands the keyboard back to the user after an agent's click
      // focuses the page; the page still behaves as focused, so menus and
      // fields it opened do not close on that blur.
      await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
      if (contents.isDestroyed() || closing.has(contents)) return undefined;
    }
    return operation(dbg, () => !released && !closing.has(contents));
  });
  let timer;
  const held = previous
    .then(() =>
      Promise.race([
        current.catch(() => undefined),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            released = true;
            resolve();
          }, MAX_HOLD_MS);
        }),
      ]),
    )
    .finally(() => clearTimeout(timer));
  debuggerOperations.set(contents, held);
  void held.then(() => {
    if (debuggerOperations.get(contents) === held) debuggerOperations.delete(contents);
  });
  return current;
}

module.exports = { runWithWebContentsDebugger, releaseBrowserFocus };
