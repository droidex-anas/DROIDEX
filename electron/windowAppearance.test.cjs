const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  applyWindowAppearance,
  createWindowAppearanceUpdater,
  defaultWindowAppearance,
  preferenceFilePath,
  readWindowAppearanceSync,
  saveWindowAppearance,
  windowOptionsForAppearance,
} = require('./windowAppearance.cjs');

test('every macOS window is created with vibrancy so it can turn translucent later', () => {
  assert.deepEqual(
    windowOptionsForAppearance({ translucent: false, backgroundColor: '#f8f7f4' }, 'darwin'),
    { backgroundColor: '#f8f7f4', vibrancy: 'under-window' },
  );
  assert.deepEqual(
    windowOptionsForAppearance({ translucent: true, backgroundColor: '#0a0a0a' }, 'darwin'),
    { backgroundColor: '#00000000', vibrancy: 'under-window' },
  );
  assert.deepEqual(
    windowOptionsForAppearance({ translucent: true, backgroundColor: '#f8f7f4' }, 'linux'),
    { backgroundColor: '#f8f7f4', vibrancy: undefined },
  );
});

test('applyWindowAppearance toggles macOS vibrancy and background in safe order', () => {
  const calls = [];
  const win = {
    isDestroyed: () => false,
    setVibrancy: (value) => calls.push(['setVibrancy', value]),
    setBackgroundColor: (value) => calls.push(['setBackgroundColor', value]),
  };

  applyWindowAppearance(win, { translucent: true, backgroundColor: '#0a0a0a' }, 'darwin');
  assert.deepEqual(calls, [
    ['setBackgroundColor', '#00000000'],
    ['setVibrancy', 'under-window'],
  ]);

  calls.length = 0;
  applyWindowAppearance(win, { translucent: false, backgroundColor: '#f8f7f4' }, 'darwin');
  assert.deepEqual(calls, [
    ['setVibrancy', null],
    ['setBackgroundColor', '#f8f7f4'],
  ]);
});

test('window appearance preference persists and falls back safely on missing or corrupt files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-window-appearance-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const filePath = preferenceFilePath(dir);

  assert.deepEqual(readWindowAppearanceSync({ filePath }), defaultWindowAppearance());

  const saved = await saveWindowAppearance({
    filePath,
    translucent: true,
    backgroundColor: '#F8F7F4',
    fs: fsp,
  });
  assert.deepEqual(saved, { translucent: true, backgroundColor: '#f8f7f4' });
  assert.deepEqual(readWindowAppearanceSync({ filePath }), {
    translucent: true,
    backgroundColor: '#f8f7f4',
  });

  fs.writeFileSync(filePath, 'not json', 'utf8');
  assert.deepEqual(readWindowAppearanceSync({ filePath }), defaultWindowAppearance());

  fs.writeFileSync(filePath, JSON.stringify({ version: 1, translucent: true }), 'utf8');
  assert.deepEqual(readWindowAppearanceSync({ filePath }), defaultWindowAppearance());
});

test('window appearance updater serializes overlapping updates and applies live changes when persistence fails', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'droidex-window-appearance-queue-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const filePath = preferenceFilePath(dir);

  let markFirstWriteStarted;
  const firstWriteStarted = new Promise((resolve) => {
    markFirstWriteStarted = resolve;
  });
  let releaseFirstWrite;
  let writeCount = 0;
  let failNextWrite = false;
  const applied = [];

  const controlledFs = {
    mkdir: (...args) => fsp.mkdir(...args),
    unlink: (...args) => fsp.unlink(...args),
    rename: (...args) => fsp.rename(...args),
    writeFile: async (...args) => {
      writeCount += 1;
      if (writeCount === 1) {
        markFirstWriteStarted();
        await new Promise((resolve) => {
          releaseFirstWrite = resolve;
        });
      }
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error('ENOSPC');
      }
      return fsp.writeFile(...args);
    },
  };

  const update = createWindowAppearanceUpdater({
    filePath,
    applyWindowAppearance: (appearance) => applied.push(appearance),
    fs: controlledFs,
  });

  assert.deepEqual(update.getCurrent(), defaultWindowAppearance());

  // Invalid payloads reject before touching the window, cache, or disk.
  await assert.rejects(() => update({ translucent: 'yes', backgroundColor: '#0a0a0a' }));
  assert.equal(applied.length, 0);
  assert.deepEqual(update.getCurrent(), defaultWindowAppearance());

  // Overlapping updates commit strictly in arrival order even while the first write blocks,
  // and getCurrent() immediately reflects the newest valid appearance for reopened windows.
  const first = update({ translucent: true, backgroundColor: '#0A0A0A' });
  await firstWriteStarted;
  assert.deepEqual(update.getCurrent(), { translucent: true, backgroundColor: '#0a0a0a' });
  assert.deepEqual(applied, [{ translucent: true, backgroundColor: '#0a0a0a' }]);

  const second = update({ translucent: false, backgroundColor: '#F8F7F4' });
  assert.deepEqual(update.getCurrent(), { translucent: false, backgroundColor: '#f8f7f4' });

  releaseFirstWrite();
  await Promise.all([first, second]);
  assert.deepEqual(applied, [
    { translucent: true, backgroundColor: '#0a0a0a' },
    { translucent: false, backgroundColor: '#f8f7f4' },
  ]);
  assert.deepEqual(readWindowAppearanceSync({ filePath }), {
    translucent: false,
    backgroundColor: '#f8f7f4',
  });

  // A persistence error still applies the live window change, rejects the caller,
  // and leaves the queue usable for later updates.
  failNextWrite = true;
  await assert.rejects(() => update({ translucent: true, backgroundColor: '#111111' }), /ENOSPC/);
  assert.deepEqual(applied.at(-1), { translucent: true, backgroundColor: '#111111' });

  const recovered = await update({ translucent: false, backgroundColor: '#222222' });
  assert.deepEqual(recovered, { translucent: false, backgroundColor: '#222222' });
  assert.deepEqual(readWindowAppearanceSync({ filePath }), {
    translucent: false,
    backgroundColor: '#222222',
  });
});
