import test from 'node:test';
import assert from 'node:assert/strict';
import { childEnv } from './childEnv.js';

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
