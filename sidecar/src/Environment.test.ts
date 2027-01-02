import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { childEnv } from './childEnv.js';
import { hasCliLogin, resolveDroidPath, wrapDroidInvocation } from './Environment.js';

test('a Droid login kept in the Windows keyring counts as signed in', (t) => {
  const factory = mkdtempSync(join(tmpdir(), 'droidex-cli-login-'));
  t.after(() => rmSync(factory, { recursive: true, force: true }));
  assert.equal(hasCliLogin(factory), false);
  writeFileSync(join(factory, 'auth.v2.keyring'), '');
  assert.equal(hasCliLogin(factory), true);
});

test('childEnv drops the app-private variables and keeps the user shell', () => {
  const env = childEnv({
    PATH: '/usr/bin',
    HOME: '/Users/someone',
    SHELL: '/bin/zsh',
    LANG: 'en_US.UTF-8',
    DROID_PATH: '/usr/local/bin/droid',
    FACTORY_API_KEY: 'user-key',
    DROIDEX_USER_DATA_DIR: '/profile',
    DROIDEX_HISTORY_DIR: '/profile/history',
    BRIDGE_PORT: '1234',
    BRIDGE_TOKEN: 'secret',
    CANVAS_ASSET_SECRET: 'synthetic-secret',
    CANVAS_EXPORT_TOKEN: 'secret',
    BRIDGE_EXIT_ON_STDIN_CLOSE: '1',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_START_URL: 'http://localhost:5173',
    SIDECAR_ENTRY: '/sidecar/dist/index.js',
    UNSET: undefined,
  });

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/Users/someone',
    SHELL: '/bin/zsh',
    LANG: 'en_US.UTF-8',
    DROID_PATH: '/usr/local/bin/droid',
    FACTORY_API_KEY: 'user-key',
  });
});

test('Windows finds a CLI by its PATHEXT extension, in install folders before PATH', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  const home = mkdtempSync(join(tmpdir(), 'droidex-windows-cli-'));
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    for (const [name, value] of Object.entries(before))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    rmSync(home, { recursive: true, force: true });
  });
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const onPath = join(home, 'tools');
  const env = {
    DROID_PATH: '',
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'Roaming'),
    LOCALAPPDATA: join(home, 'Local'),
    PATH: onPath,
    PATHEXT: '.exe;.bat;.cmd',
  };
  const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  const install = (path: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    return path;
  };

  // The shell script npm writes beside its shim is not something Windows runs.
  install(join(home, 'Roaming', 'npm', 'droid'));
  assert.equal(resolveDroidPath(), 'droid');
  const batch = install(join(onPath, 'droid.bat'));
  assert.equal(resolveDroidPath(), batch);
  const npm = install(join(home, 'Roaming', 'npm', 'droid.cmd'));
  assert.equal(resolveDroidPath(), npm);
  const native = install(join(home, '.factory', 'bin', 'droid.exe'));
  assert.equal(resolveDroidPath(), native);
});

test('a Windows shim runs through cmd.exe with its arguments escaped', () => {
  const args = ['mcp', 'https://example.com/?a=1&calc'];
  const { execArgs, windowsVerbatimArguments } = wrapDroidInvocation(
    'C:\\npm\\droid.cmd',
    args,
    'win32',
  );
  assert.deepEqual(execArgs, [
    '/d',
    '/s',
    '/c',
    String.raw`"C:\npm\droid.cmd ^^^"mcp^^^" ^^^"https://example.com/^^^?a=1^^^&calc^^^""`,
  ]);
  assert.equal(windowsVerbatimArguments, true);
  for (const [path, platform] of [
    ['C:\\bin\\droid.exe', 'win32'],
    ['/usr/local/bin/droid', 'darwin'],
  ] as const)
    assert.deepEqual(wrapDroidInvocation(path, args, platform), { execPath: path, execArgs: args });
});
