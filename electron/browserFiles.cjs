// The files an agent gives a page. They come from the chat's project folder
// only. A click that asks for one opens no chooser on the user's screen; the
// agent is told which field to fill instead.

const { realpathSync, statSync } = require('node:fs');
const { resolve, sep } = require('node:path');
const { documentFrames, send } = require('./browserFrames.cjs');
const { tell } = require('./browserInterruptions.cjs');
const { refFor } = require('./browserRefs.cjs');

function createBrowserFiles({ reading, runWithWebContentsDebugger }) {
  async function withoutChooser(contents, entry, run) {
    const asked = [];
    const onMessage = (_event, method, params) => {
      if (method === 'Page.fileChooserOpened') asked.push(params);
    };
    // Each process that draws a part of the page answers for its own frames.
    const intercept = (enabled) =>
      runWithWebContentsDebugger(contents, async (dbg) => {
        dbg.removeListener('message', onMessage);
        if (enabled) dbg.on('message', onMessage);
        const sessions = new Set((await documentFrames(dbg)).map(({ sessionId }) => sessionId));
        for (const sessionId of sessions) {
          if (enabled) await send(dbg, sessionId, 'Page.enable');
          await send(dbg, sessionId, 'Page.setInterceptFileChooserDialog', { enabled });
        }
      });
    try {
      await intercept(true);
      await run();
    } finally {
      await intercept(false).catch(() => undefined);
    }
    for (const { frameId, backendNodeId } of asked) {
      const frames = await reading.withPage(contents, (dbg) => documentFrames(dbg));
      const frame = frames.find(({ id }) => id === frameId);
      if (!frame) continue;
      const ref = refFor(entry, frame.loaderId, backendNodeId);
      tell(
        entry,
        `The page asks for a file. Give it one with browser_fill on ${ref}: the value is the path of a file in the project folder.`,
      );
    }
  }

  // One path a line, each inside the project folder.
  async function setFiles(contents, entry, { ref, value, folder }) {
    const files = String(value)
      .split('\n')
      .map((path) => path.trim())
      .filter(Boolean)
      .map((path) => fileIn(folder, path));
    await reading.withPage(contents, async (dbg) => {
      const { backendNodeId, frame } = await reading.lookupRef(dbg, entry, ref);
      await send(dbg, frame.sessionId, 'DOM.setFileInputFiles', { files, backendNodeId });
    });
  }

  return { withoutChooser, setFiles };
}

function fileIn(folder, path) {
  if (!folder) throw new Error('This chat has no project folder to take a file from.');
  const root = realpathSync(folder);
  let file;
  try {
    file = realpathSync(resolve(root, path));
  } catch {
    throw new Error(`There is no file ${path} in the project folder.`);
  }
  if (!file.startsWith(root + sep) || !statSync(file).isFile())
    throw new Error(`${path} is not a file in the project folder, and only those can be given.`);
  return file;
}

module.exports = { createBrowserFiles };
