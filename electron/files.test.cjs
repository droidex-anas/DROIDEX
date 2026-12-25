const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  listDirectory,
  readPreview,
  writeDocument,
  openDefault,
  revealInFolder,
  classifyByName,
  TEXT_PREVIEW_CAP_BYTES,
} = require('./files.cjs');

// ---------------------------------------------------------------------------
// Temp workspace fixture used across the filesystem-touching tests.
// ---------------------------------------------------------------------------

let root;
let rootReal; // realpath of `root`, used for assertions that go through resolveWithin
let outside; // a directory outside `root` used for escape attempts

test.before(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'files-root-'));
  rootReal = await fsp.realpath(root);
  outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'files-outside-'));
  await fsp.symlink(outside, path.join(root, 'escape-link'), 'dir');
  await fsp.mkdir(path.join(root, 'sub'), { recursive: true });
  await fsp.mkdir(path.join(root, 'empty'), { recursive: true });
  await fsp.writeFile(path.join(root, 'alpha.md'), '# Alpha\n');
  await fsp.writeFile(path.join(root, 'beta.txt'), 'beta contents\n');
  await fsp.writeFile(path.join(root, '..notes.txt'), 'valid dotted name\n');
  await fsp.writeFile(path.join(root, 'zeta.json'), JSON.stringify({ ok: true }));
  await fsp.writeFile(path.join(root, 'sub', 'nested.txt'), 'nested\n');
  // 1 MiB text file (well under the 5 MiB cap) for preview read.
  await fsp.writeFile(path.join(root, 'sub', 'big.txt'), 'a'.repeat(1024 * 1024));
  // Small binary image stub.
  await fs.promises.writeFile(
    path.join(root, 'sub', 'tiny.png'),
    Buffer.from([0x89, 0x5, 0x4e, 0x47]),
  );
  // A .json file whose contents are actually binary (NUL bytes) — used to
  // prove the text classifier refuses to inline packed binary payloads.
  await fs.promises.writeFile(
    path.join(root, 'sub', 'fake.json'),
    Buffer.concat([Buffer.from('head'), Buffer.from([0, 0, 0]), Buffer.from('tail')]),
  );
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

test('readPreview supports names beginning with two dots', async () => {
  const preview = await readPreview(root, '..notes.txt');
  assert.equal(preview.text, 'valid dotted name\n');
});

// ---------------------------------------------------------------------------
// listDirectory
// ---------------------------------------------------------------------------

test('listDirectory returns folders-first, alphabetical, non-recursive entries', async () => {
  const listing = await listDirectory(root);
  assert.equal(listing.capped, false);
  assert.equal(listing.permissionDenied, false);
  const kinds = listing.entries.map((e) => e.kind);
  // All directories must appear before any file in the sorted output.
  // The fixture root holds both directories and files, so the order is always checkable.
  assert.ok(
    kinds.lastIndexOf('directory') < kinds.indexOf('file'),
    'directories must sort before files',
  );
  const names = listing.entries.map((e) => e.name).sort();
  // The listing is not recursive, so nested.txt under sub/ must not appear.
  assert.ok(!names.includes('nested.txt'));
  // alpha.md, beta.txt, zeta.json live at the top level.
  assert.ok(names.includes('alpha.md'));
  assert.ok(!names.includes('escape-link'));
  for (const entry of listing.entries) {
    assert.ok(entry.kind === 'directory' || entry.kind === 'file');
    assert.deepEqual(Object.keys(entry).sort(), ['kind', 'name']);
  }
});

test('listDirectory rejects traversal and out-of-root targets', async () => {
  await assert.rejects(() => listDirectory(root, '../'), /escapes root/);
  await assert.rejects(() => listDirectory(root, 'escape-link'), /escapes root/);
});

test('listDirectory rejects non-directory targets', async () => {
  await assert.rejects(() => listDirectory(root, 'alpha.md'), { code: 'ENOTDIR' });
});

test('listDirectory respects the cap, reports truncation and reads no child metadata', async (t) => {
  // Build a directory with more entries than the requested cap.
  const capDir = path.join(root, 'capped-dir');
  await fsp.mkdir(capDir, { recursive: true });
  for (let i = 0; i < 5; i += 1) {
    await fsp.writeFile(path.join(capDir, `f${i}.txt`), String(i));
  }
  let childMetadataReads = 0;
  const originalLstat = fsp.lstat;
  const capDirReal = await fsp.realpath(capDir);
  t.mock.method(fsp, 'lstat', async (target) => {
    if (path.dirname(target) === capDirReal) childMetadataReads += 1;
    return originalLstat(target);
  });
  const listing = await listDirectory(root, 'capped-dir', { cap: 2 });
  assert.equal(listing.entries.length, 2);
  assert.equal(listing.capped, true);
  assert.ok(listing.totalSeen >= 5);
  assert.equal(childMetadataReads, 0);
});

// ---------------------------------------------------------------------------
// readPreview
// ---------------------------------------------------------------------------

test('readPreview returns UTF-8 text for text files under the cap', async () => {
  const payload = await readPreview(root, 'beta.txt');
  assert.equal(payload.category, 'text');
  assert.equal(payload.previewable, true);
  assert.equal(payload.encoding, 'utf8');
  assert.equal(payload.text, 'beta contents\n');
  assert.equal(payload.oversize, undefined);
  assert.equal(payload.sizeCapBytes, TEXT_PREVIEW_CAP_BYTES);
  assert.equal(payload.path.relative, 'beta.txt');
});

test('readPreview returns a Buffer (not base64) for binary previewable categories', async () => {
  const payload = await readPreview(root, 'sub/tiny.png');
  assert.equal(payload.category, 'image');
  assert.equal(payload.encoding, 'binary');
  assert.equal(payload.ctimeMs, (await fsp.stat(path.join(root, 'sub', 'tiny.png'))).ctimeMs);
  assert.ok(Buffer.isBuffer(payload.data), 'data should be a Buffer');
  assert.deepEqual(Array.from(payload.data.slice(0, 4)), [0x89, 0x05, 0x4e, 0x47]);
  assert.equal(payload.oversize, undefined);
  const unchanged = await readPreview(root, 'sub/tiny.png');
  assert.equal(unchanged.ctimeMs, payload.ctimeMs);
  const target = path.join(root, 'sub', 'tiny.png');
  const originalStat = await fsp.stat(target);
  const replacement = Buffer.from(payload.data);
  replacement[1] = 6;
  await fsp.writeFile(target, replacement);
  await fsp.utimes(target, originalStat.atime, originalStat.mtime);
  const updated = await readPreview(root, 'sub/tiny.png');
  assert.equal(updated.totalSize, payload.totalSize);
  assert.deepEqual(updated.data, replacement);
  assert.ok(Math.abs((await fsp.stat(target)).mtimeMs - originalStat.mtimeMs) < 1);
  assert.notEqual(updated.ctimeMs, payload.ctimeMs);
});

test('readPreview short-circuits external categories without reading bytes', async () => {
  // Create an archive-stub file under root.
  const archivePath = path.join(root, 'bundle.zip');
  await fsp.writeFile(archivePath, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  const payload = await readPreview(root, 'bundle.zip');
  assert.equal(payload.category, 'external');
  assert.equal(payload.previewable, false);
  assert.equal(payload.reason, 'external-fallback');
  assert.equal(payload.data, undefined);
  assert.equal(payload.text, undefined);
});

test('readPreview reports oversize files without reading their payload', async () => {
  // Write a file just past the text cap. (We do not inflate a real 5 MiB
  // file here; instead we temporarily shrink behaviour by writing a 6 MiB
  // sparse text file.)
  const bigPath = path.join(root, 'oversize.txt');
  const fh = await fsp.open(bigPath, 'w');
  // Allocate a file larger than the text cap using truncate (sparse on most FS).
  await fh.truncate(TEXT_PREVIEW_CAP_BYTES + 1);
  await fh.close();
  const payload = await readPreview(root, 'oversize.txt');
  assert.equal(payload.category, 'text');
  assert.equal(payload.oversize, true);
  assert.equal(payload.text, undefined);
  assert.ok(payload.totalSize > TEXT_PREVIEW_CAP_BYTES);
});

test('readPreview refuses to inline a binary payload masquerading as text', async () => {
  const payload = await readPreview(root, 'sub/fake.json');
  assert.equal(payload.category, 'external');
  assert.equal(payload.previewable, false);
  assert.equal(payload.reason, 'binary-in-text-extension');
  assert.equal(payload.text, undefined);
});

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

test('openDefault invokes shell.openPath, surfaces its error string, and refuses a missing shell', async () => {
  const calls = [];
  let openPathResult = ''; // Electron returns an empty string on success
  const shell = {
    async openPath(target) {
      calls.push(target);
      return openPathResult;
    },
    async showItemInFolder() {},
  };
  const result = await openDefault(root, 'alpha.md', shell);
  assert.equal(result.opened, true);
  assert.deepEqual(calls, [path.join(rootReal, 'alpha.md')]);

  openPathResult = 'Failed to open';
  await assert.rejects(() => openDefault(root, 'alpha.md', shell), /Failed to open/);

  // A missing shell helper must throw a descriptive error instead of silently succeeding.
  await assert.rejects(() => openDefault(root, 'alpha.md', {}), /shell.openPath is required/);
});

test('openDefault rejects directories and path escapes', async () => {
  const shell = {
    async openPath() {
      return '';
    },
    async showItemInFolder() {},
  };
  await assert.rejects(() => openDefault(root, 'sub', shell), { code: 'EINVAL' });
  await assert.rejects(() => openDefault(root, '../outside', shell), /escapes root/);
});

test('openDefault verifies path identity after opening the descriptor', async () => {
  const shell = {
    async openPath() {
      assert.fail('openPath must not run after an identity mismatch');
    },
  };
  await expectPostOpenIdentityMismatch(() => openDefault(root, 'alpha.md', shell));
});

test('revealInFolder invokes the injected shell.showItemInFolder for files and directories', async () => {
  const revealed = [];
  const shell = {
    async openPath() {
      return '';
    },
    async showItemInFolder(target) {
      revealed.push(target);
    },
  };
  const fileResult = await revealInFolder(root, 'alpha.md', shell);
  assert.equal(fileResult.revealed, true);
  assert.equal(revealed.length, 1);

  const dirResult = await revealInFolder(root, 'sub', shell);
  assert.equal(dirResult.revealed, true);
  assert.equal(revealed.length, 2);

  await assert.rejects(
    () => revealInFolder(root, 'alpha.md', {}),
    /shell.showItemInFolder is required/,
  );
  await assert.rejects(() => revealInFolder(root, '../outside', shell), /escapes root/);
});

test('classifyByName routes previewable types to their categories and the rest to external', () => {
  for (const name of [
    'readme.md',
    'data.csv',
    'schema.json',
    'Dockerfile',
    'MAKEFILE',
    '.gitignore',
    '.npmrc',
  ]) {
    assert.equal(classifyByName(name), 'text', `expected ${name} to be text`);
  }
  assert.equal(classifyByName('logo.png'), 'image');
  assert.equal(classifyByName('photo.JPG'), 'image');
  assert.equal(classifyByName('icon.svg'), 'image');
  assert.equal(classifyByName('paper.pdf'), 'pdf');
  assert.equal(classifyByName('report.docx'), 'docx');
  assert.equal(classifyByName('sheet.xlsx'), 'xlsx');
  assert.equal(classifyByName('walkthrough.MP4'), 'video');
  assert.equal(classifyByName('recording.mov'), 'video');
  assert.equal(classifyByName('voice-note.m4a'), 'audio');
  // Legacy and macro-enabled Office formats open externally, like archives and unknown types.
  for (const name of [
    'old.doc',
    'macro.docm',
    'legacy.xls',
    'macro.xlsm',
    'slides.ppt',
    'macro.pptm',
    'archive.zip',
    'binary.exe',
    'noextension',
  ]) {
    assert.equal(classifyByName(name), 'external', `expected ${name} to be external`);
  }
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
