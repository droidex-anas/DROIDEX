import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hostKitFonts } from './canvasFontAssets.js';

test('hostKitFonts rejects a symlinked font store even after a warm cache hit', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'canvas-fonts-symlink-'));
  const previous = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = profile;
  t.after(async () => {
    if (previous === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous;
    await rm(profile, { recursive: true, force: true });
  });
  const encoded = Buffer.from('wOF2symlink-check').toString('base64');
  const source = `@font-face { font-family: SymlinkCheck; src: url(data:font/woff2;base64,${encoded}); }`;
  await hostKitFonts(source);
  const storeDir = join(profile, 'canvas-fonts');
  const movedDir = join(profile, 'canvas-fonts-moved');
  await rename(storeDir, movedDir);
  await symlink(movedDir, storeDir);
  await assert.rejects(() => hostKitFonts(source), /The Canvas font store is not a directory\./);
});
