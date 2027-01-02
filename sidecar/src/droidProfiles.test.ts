import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { droidHome, droidProfileForSessionPath } from './droidProfiles.js';

test('Alt 2 runs on its own login and refuses the one Alt uses', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'droid-profiles-'));
  t.after(() => {
    delete process.env.DROIDEX_ALT_HOME;
    delete process.env.DROIDEX_ALT2_HOME;
    rmSync(root, { recursive: true, force: true });
  });
  const [alt, alt2] = ['alt', 'alt2'].map((name) => {
    const home = join(root, name);
    mkdirSync(join(home, '.factory'), { recursive: true });
    writeFileSync(join(home, '.factory', 'auth.v2.key'), name);
    return home;
  });
  process.env.DROIDEX_ALT_HOME = alt;
  process.env.DROIDEX_ALT2_HOME = alt2;
  assert.equal(droidHome('alt'), alt);
  assert.equal(droidHome('alt2'), alt2);

  process.env.DROIDEX_ALT2_HOME = alt;
  assert.throws(() => droidHome('alt2'), /Alt 2 home must use a separate Factory login/);
});

test('Alt 2 refuses a Windows keyring login it shares with Alt', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'droid-profile-keyring-'));
  t.after(() => {
    delete process.env.DROIDEX_ALT_HOME;
    delete process.env.DROIDEX_ALT2_HOME;
    rmSync(root, { recursive: true, force: true });
  });
  const alt = join(root, 'alt');
  const alt2 = join(root, 'alt2');
  const marker = (home: string) => join(home, '.factory', 'auth.v2.keyring');
  mkdirSync(marker(alt), { recursive: true });
  mkdirSync(marker(alt2), { recursive: true });
  process.env.DROIDEX_ALT_HOME = alt;
  process.env.DROIDEX_ALT2_HOME = alt2;
  assert.equal(droidHome('alt2'), alt2);

  // Windows links a file only for an administrator, but a directory for anyone.
  rmSync(marker(alt2), { recursive: true });
  symlinkSync(marker(alt), marker(alt2), 'junction');
  assert.throws(() => droidHome('alt2'), /must not share Alt’s authentication files/);
});

test('droidProfileForSessionPath classifies alt and alt2 paths even without active logins', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'droid-profile-paths-'));
  const alt = join(root, 'alt');
  const alt2 = join(root, 'alt2');
  process.env.DROIDEX_ALT_HOME = alt;
  process.env.DROIDEX_ALT2_HOME = alt2;
  t.after(() => {
    delete process.env.DROIDEX_ALT_HOME;
    delete process.env.DROIDEX_ALT2_HOME;
    rmSync(root, { recursive: true, force: true });
  });

  assert.equal(droidProfileForSessionPath(join(alt, '.factory', 'sessions', 's1.jsonl')), 'alt');
  assert.equal(droidProfileForSessionPath(join(alt2, '.factory', 'sessions', 's2.jsonl')), 'alt2');
  assert.equal(
    droidProfileForSessionPath(join(root, '.factory', 'sessions', 's3.jsonl')),
    undefined,
  );
});
