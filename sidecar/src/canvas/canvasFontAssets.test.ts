import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { hostKitFonts } from './canvasFontAssets.js';

test('kit fonts become one host asset each instead of artifact data URLs', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'canvas-fonts-'));
  const previous = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = profile;
  t.after(async () => {
    if (previous === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous;
    await rm(profile, { recursive: true, force: true });
  });
  const fontDirectory = join(import.meta.dirname, 'presets', 'fonts');
  const inter = JSON.parse(await readFile(join(fontDirectory, 'inter.json'), 'utf8')) as {
    css: string;
  };
  const second = Buffer.from('wOF2second-font').toString('base64');
  const source = `${inter.css}@font-face { font-family: Second; src: url(data:font/woff2;base64,${second}); }`;
  const hosted = await hostKitFonts(source);
  assert.equal(hosted.includes('data:font/woff2;base64,'), false);
  assert.equal((hosted.match(/droidex-canvas-preview:\/\/preview\/font\//g) ?? []).length, 2);
  assert.ok(Buffer.byteLength(hosted) * 10 < Buffer.byteLength(source));
  assert.equal((await readdir(join(profile, 'canvas-fonts'))).length, 2);
  assert.equal(await hostKitFonts(source), hosted);
  const quoted = await hostKitFonts(inter.css.replace(/url\((data:[^)]*)\)/, 'url("$1")'));
  assert.equal(quoted.includes('data:font/woff2;base64,'), false);
  assert.equal((await readdir(join(profile, 'canvas-fonts'))).length, 2);
  // Deleting a derived font file while the worker stays alive must restore it on the next compile.
  await rm(join(profile, 'canvas-fonts'), { recursive: true, force: true });
  assert.equal(await hostKitFonts(source), hosted);
  assert.equal((await readdir(join(profile, 'canvas-fonts'))).length, 2);
});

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

test('hostKitFonts rejects an in-place corrupted font file even after a warm cache hit', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'canvas-fonts-corrupt-'));
  const previous = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = profile;
  t.after(async () => {
    if (previous === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous;
    await rm(profile, { recursive: true, force: true });
  });
  const payload = Buffer.from('wOF2corrupt-check');
  const source = `@font-face { font-family: CorruptCheck; src: url(data:font/woff2;base64,${payload.toString('base64')}); }`;
  await hostKitFonts(source);
  const storeDir = join(profile, 'canvas-fonts');
  const [fontFile] = await readdir(storeDir);
  assert.ok(fontFile);
  // Overwrite with identical byte length to ensure metadata changes still trigger digest verification.
  await writeFile(join(storeDir, fontFile), Buffer.from('wOF2CORRUPT-CHECK'));
  await assert.rejects(() => hostKitFonts(source), /The saved Canvas font is damaged\./);
});
