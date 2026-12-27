const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');

test('a picker opens where the last pick was made, and a cancel does not move it', async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-opendialog-test-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const electron = createElectronStub({
    appRoot: path.resolve(__dirname, '..'),
    userData,
    version: '0.0.0-test',
  });
  const openedIn = [];
  let answer;
  electron.dialog = {
    showOpenDialog: async (_window, { defaultPath }) => {
      openedIn.push(defaultPath);
      return answer;
    },
  };
  installElectronStub(electron, path.join(userData, 'resources'));
  const { showOpenDialog } = require('./openDialog.cjs');

  answer = { canceled: false, filePaths: ['/work/projects/first'] };
  assert.deepEqual(await showOpenDialog(null, {}), answer);
  answer = { canceled: true, filePaths: [] };
  await showOpenDialog(null, {});
  await showOpenDialog(null, {});

  assert.deepEqual(openedIn, [undefined, '/work/projects', '/work/projects']);
});
