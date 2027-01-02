// The user's linked PCs, for `window.droidex.yourPcs`. The engine holds the links; this
// passes the main window's requests to it over the private line of its process.

const { randomUUID } = require('node:crypto');

const STOPPED = { ok: false, error: 'DROIDEX’s engine stopped. Try again in a moment.' };

/** Bound to one run of the sidecar. A code is shown until the user types it on the other PC, so nothing times out. */
function createYourPcsChannel(child, onChange) {
  const pending = new Map();
  let closed = false;
  const close = () => {
    closed = true;
    for (const settle of pending.values()) settle(STOPPED);
    pending.clear();
  };
  child.on('disconnect', close);
  child.on('exit', close);
  child.on('message', (message) => {
    if (message?.type === 'yourPcs.changed') onChange(message.state);
    if (message?.type !== 'yourPcs.reply') return;
    pending.get(message.id)?.(message.reply);
    pending.delete(message.id);
  });
  return (request) =>
    new Promise((resolve) => {
      const id = randomUUID();
      pending.set(id, resolve);
      if (closed || !child.connected) close();
      else child.send({ type: 'yourPcs.request', id, request }, (error) => error && close());
    });
}

// Registered on ipcMain directly rather than through desktopIpc, so a paired Remote
// browser can never reach it; only the main window's top frame can.
function registerYourPcsIpc({ ipcMain, assertRenderer, ask }) {
  ipcMain.handle('your-pcs', (event, request) => {
    assertRenderer(event);
    return ask(request).catch((error) => {
      console.error('The engine could not be asked about linked PCs:', error);
      return STOPPED;
    });
  });
}

module.exports = { createYourPcsChannel, registerYourPcsIpc };
