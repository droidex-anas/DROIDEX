const test = require('node:test');
const assert = require('node:assert');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  listDirectory,
  readPreview,
  writeDocument,
  openDefault,
  revealInFolder,
} = require('./files.cjs');

let root;
let outside; // a directory outside `root` used for escape attempts

test.before(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'files-root-'));
  outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'files-outside-'));
  await fsp.symlink(outside, path.join(root, 'escape-link'), 'dir');
  await fsp.mkdir(path.join(root, 'sub'));
  await fsp.writeFile(path.join(root, 'alpha.md'), '# Alpha\n');
  await fsp.writeFile(path.join(root, 'beta.txt'), 'beta contents\n');
});

test.after(async () => {
  await Promise.all([
    fsp.rm(root, { recursive: true, force: true }),
    fsp.rm(outside, { recursive: true, force: true }),
  ]);
});

async function expectPostOpenIdentityMismatch(operation) {
  const originalOpen = fsp.open;
  const originalLstat = fsp.lstat;
  let opened = false;
  fsp.open = async (...args) => {
    const handle = await originalOpen(...args);
    opened = true;
    return handle;
  };
  fsp.lstat = async (...args) => {
    assert.equal(opened, true, 'path identity must be checked after opening the descriptor');
    const stat = await originalLstat(...args);
    return { ...stat, ino: Number(stat.ino) + 1 };
  };
  try {
    await assert.rejects(operation, /file changed/);
  } finally {
    fsp.open = originalOpen;
    fsp.lstat = originalLstat;
  }
}

// ---------------------------------------------------------------------------
// listDirectory
// ---------------------------------------------------------------------------

test('listDirectory rejects traversal and out-of-root targets', async () => {
  await assert.rejects(() => listDirectory(root, '../'), /escapes root/);
  await assert.rejects(() => listDirectory(root, 'escape-link'), /escapes root/);
});

// ---------------------------------------------------------------------------
// readPreview
// ---------------------------------------------------------------------------

test('readPreview rejects non-file targets and path escapes', async () => {
  await assert.rejects(() => readPreview(root, 'sub'), { code: 'EINVAL' });
  await assert.rejects(() => readPreview(root, '../outside'), /escapes root/);
  await assert.rejects(() => readPreview(root, 'escape-link'), /escapes root/);
});

test('readPreview verifies path identity after opening the descriptor', async () => {
  await expectPostOpenIdentityMismatch(() => readPreview(root, 'beta.txt'));
});

// ---------------------------------------------------------------------------
// openDefault / revealInFolder with injected shell doubles
// ---------------------------------------------------------------------------

test('openDefault rejects directories and path escapes', async () => {
  const shell = {
    async openPath() {
      return '';
    },
    async showItemInFolder() {},
  };
  await assert.rejects(() => openDefault(root, 'sub', shell), { code: 'EINVAL' });
  await assert.rejects(() => openDefault(root, '../outside', shell), /escapes root/);
  await assert.rejects(() => revealInFolder(root, '../outside', shell), /escapes root/);
});

test('openDefault verifies path identity after opening the descriptor', async () => {
  const shell = {
    async openPath() {
      assert.fail('openPath must not run after an identity mismatch');
    },
  };
  await expectPostOpenIdentityMismatch(() => openDefault(root, 'alpha.md', shell));
});

test('writeDocument saves over the copy it was edited from and refuses a newer one', async () => {
  const file = path.join(root, 'sub', 'doc.md');
  await fsp.writeFile(file, 'one\r\n', { mode: 0o640 });
  await writeDocument(root, 'sub/doc.md', { expected: 'one\r\n', text: 'two\r\n' });
  assert.equal(await fsp.readFile(file, 'utf8'), 'two\r\n');
  assert.equal((await fsp.stat(file)).mode & 0o777, 0o640);

  await assert.rejects(
    writeDocument(root, 'sub/doc.md', { expected: 'one\r\n', text: 'three' }),
    /changed after you opened it/,
  );
  await assert.rejects(writeDocument(root, 'beta.txt', { expected: 'beta contents\n', text: '' }));
  await assert.rejects(writeDocument(root, 'escape-link/x.md', { expected: '', text: 'x' }));
  assert.equal(await fsp.readFile(file, 'utf8'), 'two\r\n');
  const left = await fsp.readdir(path.join(root, 'sub'));
  assert.deepEqual(
    left.filter((name) => name.endsWith('.tmp')),
    [],
  );
});
