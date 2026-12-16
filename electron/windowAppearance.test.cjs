const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  applyWindowAppearance,
  defaultWindowAppearance,
  preferenceFilePath,
  readWindowAppearanceSync,
  saveWindowAppearance,
  windowOptionsForAppearance,
} = require('./windowAppearance.cjs');

test('opaque appearance disables macOS vibrancy and uses the theme background', () => {
  assert.deepEqual(
    windowOptionsForAppearance({ translucent: false, backgroundColor: '#f8f7f4' }, 'darwin'),
    { backgroundColor: '#f8f7f4', vibrancy: undefined },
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
