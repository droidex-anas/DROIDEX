const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

test('draft attachments outlive a Remote browser that sweeps or reconnects', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-filesipc-test-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const electron = createElectronStub({
    appRoot: path.resolve(__dirname, '..'),
    userData,
    version: '0.0.0-test',
  });
  electron.clipboard = { writeText: async () => {}, write: async () => {} };
  electron.shell = { openExternal: async () => {} };
  installElectronStub(electron, path.join(userData, 'resources'));

  const store = path.join(userData, 'chat-attachments');
  const objects = path.join(store, 'objects');
  fs.mkdirSync(objects, { recursive: true });
  const draftName = `${sha('laptop-draft')}.png`;
  const draft = path.join(objects, draftName);
  fs.writeFileSync(draft, 'laptop-draft');
  const stale = Date.now() - 60 * 60 * 1000;
  fs.writeFileSync(
    path.join(store, 'attachments.json'),
    JSON.stringify({
      version: 1,
      objects: {
        [draftName]: {
          state: 'draft',
          refs: 1,
          pins: 0,
          mime: 'image/png',
          createdAt: stale,
          lastReferencedAt: stale,
        },
      },
    }),
  );

  const { createDesktopIpc } = require('./desktopIpc.cjs');
  const { registerFilesIpc } = require('./filesIpc.cjs');
  const { createRemoteDesktop } = require('./remoteDesktop.cjs');
  const desktopIpc = createDesktopIpc({ ipcMain: electron.ipcMain, assertRenderer: () => {} });
  registerFilesIpc({
    desktopIpc,
    filesRootAccess: {
      authorize: async () => 'token',
      tokenFor: async () => null,
      resolve: () => userData,
    },
  });
  const remote = createRemoteDesktop({
    desktopIpc,
    subscribeTerminal: () => {},
    MessageChannelMain: function MessageChannelMain() {},
  });
  remote.open('peer');

  await remote.call('peer', 'reconcileDraftAttachments', [[]]);
  assert.ok(fs.existsSync(draft), 'a Remote browser cannot sweep a known laptop draft');

  await desktopIpc.invoke('reconcile-draft-attachments', { retainedPaths: [] }, { id: 'window' });
  assert.ok(!fs.existsSync(draft), 'the laptop window still reconciles its stale drafts');

  const photo = 'data:image/png;base64,' + Buffer.from('phone-photo').toString('base64');
  const attached = await remote.call('peer', 'saveImage', [photo]);
  remote.close('peer');
  remote.open('peer-again');
  // Runs after whatever closing the first connection left to do in the store.
  await remote.call('peer-again', 'reconcileDraftAttachments', [[attached]]);
  await remote.call('peer-again', 'commitAttachments', [[attached]]);
  assert.ok(fs.existsSync(attached), 'a phone that reconnects can still send what it attached');
});
