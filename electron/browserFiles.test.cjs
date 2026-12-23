const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createBrowserFiles } = require('./browserFiles.cjs');

test('an agent gives a page only files of the project folder', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'browser-files-')));
  const folder = join(root, 'project');
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(join(folder, 'docs', 'cv.txt'), 'cv');
  writeFileSync(join(root, 'secret.txt'), 'secret');
  symlinkSync(join(root, 'secret.txt'), join(folder, 'link.txt'));
  const given = [];
  const dbg = { sendCommand: async (_method, { files }) => given.push(...files) };
  const { setFiles } = createBrowserFiles({
    reading: {
      withPage: (_contents, run) => run(dbg),
      lookupRef: async () => ({ backendNodeId: 1, frame: {} }),
    },
  });
  const give = (value, from = folder) => setFiles({}, {}, { ref: 'e1', value, folder: from });

  await give('docs/cv.txt');
  assert.deepEqual(given, [join(folder, 'docs', 'cv.txt')]);
  for (const outside of ['../secret.txt', join(root, 'secret.txt'), 'link.txt', 'docs'])
    await assert.rejects(give(outside), /is not a file in the project folder/);
  await assert.rejects(give('docs/cv.txt', null), /no project folder/);
  assert.equal(given.length, 1);
});
