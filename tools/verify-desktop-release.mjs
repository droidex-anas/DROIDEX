import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { extractFile, listPackage } from '@electron/asar';
import { parse as parseYaml } from 'yaml';
import { BRIDGE_PROTOCOL_VERSION } from '../packages/protocol/src/index.ts';
import { verifyCanvasRuntime } from './verifyCanvasRuntime.mjs';

const releaseDirectory = resolve(process.argv[2] || 'release');
const platform = process.argv[3] || process.platform;
const staticOnly = process.argv.includes('--static');
const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const packagedRuntimeStartupTimeoutMs = 120_000;

const targets = {
  win32: {
    label: 'Windows',
    unpacked: 'win-unpacked',
    executable: 'DROIDEX.exe',
    metadata: 'latest.yml',
    installer: 'droidex-windows-x64.exe',
    extraAssets: ['droidex-windows-x64.exe.blockmap'],
    canvasPackage: '@napi-rs/canvas-win32-x64-msvc',
  },
  linux: {
    label: 'Linux',
    unpacked: 'linux-unpacked',
    executable: 'droidex',
    metadata: 'latest-linux.yml',
    installer: 'droidex-linux-x64.AppImage',
    extraAssets: [],
    canvasPackage: '@napi-rs/canvas-linux-x64-gnu',
  },
};
const target = targets[platform];
if (!target) throw new Error(`Unsupported desktop release target ${platform}.`);

function fail(message) {
  throw new Error(`${target.label} release verification failed: ${message}`);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function hashFile(path, algorithm, encoding) {
  return createHash(algorithm).update(readFileSync(path)).digest(encoding);
}

function assertNoPrivateBuildFiles(paths, label) {
  const forbidden = paths.filter((path) =>
    /(^|\/)(\.env(?:\.|$)|\.git(?:\/|$)|\.npmrc$)|\.(?:cer|key|map|mobileprovision|pem|p8|p12)$/i.test(
      path,
    ),
  );
  assert(forbidden.length === 0, `${label} contains private build files: ${forbidden.join(', ')}`);
}

function assertNoPrivateContent(content, label) {
  const text = content.toString('utf8');
  for (const forbidden of [
    'github.com/droidex-anas/droid-maxxing',
    '/Users/anas/',
    '.codex/worktrees/',
  ]) {
    assert(!text.includes(forbidden), `${label} contains private path or repository metadata`);
  }
}

function verifyUpdateMetadata() {
  const metadataPath = join(releaseDirectory, target.metadata);
  const metadataText = readFileSync(metadataPath, 'utf8');
  const metadata = parseYaml(metadataText);
  assert(metadata.version === packageJson.version, `${target.metadata} version is stale`);
  assert(metadata.path === target.installer, `${target.metadata} primary path is wrong`);
  assert(Array.isArray(metadata.files), `${target.metadata} files must be an array`);
  assert(
    new Set(metadata.files.map(({ url }) => url)).size === metadata.files.length,
    `${target.metadata} contains duplicate URLs`,
  );
  const primary = metadata.files.find(({ url }) => url === metadata.path);
  assert(primary, `${target.metadata} omits ${target.installer}`);
  assert(
    metadata.sha512 === primary.sha512,
    `${target.metadata} primary SHA-512 does not match its file entry`,
  );
  for (const entry of metadata.files) {
    assert(/^[^\\/]+$/.test(entry.url) && entry.url !== '.' && entry.url !== '..', `${entry.url} is not a release asset name`);
    const assetPath = join(releaseDirectory, entry.url);
    assert(statSync(assetPath).isFile(), `${entry.url} is missing`);
    assert(entry.size === statSync(assetPath).size, `${entry.url} size is stale`);
    assert(
      entry.sha512 === hashFile(assetPath, 'sha512', 'base64'),
      `${entry.url} SHA-512 is stale`,
    );
  }
  assertNoPrivateContent(metadataText, target.metadata);
}

function verifyPackagedApp() {
  const unpackedPath = join(releaseDirectory, target.unpacked);
  const resourcesPath = join(unpackedPath, 'resources');
  const executablePath = join(unpackedPath, target.executable);
  const asarPath = join(resourcesPath, 'app.asar');
  const sidecarPath = join(resourcesPath, 'sidecar', 'dist', 'sidecar.mjs');
  assert(statSync(executablePath).isFile(), 'packaged executable is missing');
  assert(statSync(asarPath).isFile(), 'app.asar is missing');
  assert(statSync(sidecarPath).isFile(), 'sidecar bundle is missing');
  verifyCanvasRuntime(join(resourcesPath, 'sidecar', 'canvas-runtime'), 'x64', platform);

  const updateConfiguration = readFileSync(join(resourcesPath, 'app-update.yml'), 'utf8');
  assert(updateConfiguration.includes('owner: droidex-anas'), 'updater owner is wrong');
  assert(updateConfiguration.includes('repo: droidex-releases'), 'updater repo is wrong');
  assert(
    updateConfiguration.includes('updaterCacheDirName: droidex-updater'),
    'updater cache identity is stale',
  );

  const asarEntries = listPackage(asarPath);
  assertNoPrivateBuildFiles(asarEntries, 'app.asar');
  assertNoPrivateContent(readFileSync(asarPath), 'app.asar');
  assertNoPrivateContent(readFileSync(sidecarPath), 'sidecar');
  const packagedMetadata = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
  assert(packagedMetadata.name === 'droidex', 'package identity is stale');
  assert(packagedMetadata.version === packageJson.version, 'package version is stale');
  assert(packagedMetadata.updateInstallMode === 'automatic', 'package must use electron-updater');
  assert(
    typeof packagedMetadata.sentryDsn === 'string' && packagedMetadata.sentryDsn.length > 0,
    'package is missing Sentry reporting configuration',
  );
  const { datadog } = packagedMetadata;
  assert(
    datadog?.distributionChannel === 'release' &&
      [datadog.applicationId, datadog.clientToken, datadog.site].every(
        (value) => typeof value === 'string' && value.length > 0,
      ),
    'package is missing Datadog installation counting configuration',
  );

  const unpackedModules = join(resourcesPath, 'app.asar.unpacked', 'node_modules');
  assert(statSync(join(unpackedModules, 'node-pty')).isDirectory(), 'node-pty is not unpacked');
  const canvasScope = join(unpackedModules, '@napi-rs');
  const canvasPackages = readdirSync(canvasScope);
  const expectedCanvas = canvasPackages.includes(target.canvasPackage.replace('@napi-rs/', ''));
  assert(expectedCanvas, 'platform-native canvas package is not unpacked');
  return { executablePath, resourcesPath, asarPath, sidecarPath };
}

function writeFalseExecutable(directory) {
  if (platform === 'win32') {
    const file = join(directory, 'false.cmd');
    writeFileSync(file, '@exit /b 1\r\n');
    return file;
  }
  const file = join(directory, 'false');
  writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

async function smokePackagedRuntime(paths) {
  const temporaryHome = mkdtempSync(join(tmpdir(), `droidex-${platform}-runtime-`));
  const databasePath = join(temporaryHome, '.factory', 'droidex', 'session-index.sqlite');
  const bridgeToken = 'release-verifier-bridge-token';
  const falseExecutable = writeFalseExecutable(temporaryHome);
  const child = spawn(paths.executablePath, [paths.sidecarPath], {
    env: {
      ...process.env,
      HOME: temporaryHome,
      USERPROFILE: temporaryHome,
      DROIDEX_USER_DATA_DIR: join(temporaryHome, 'user-data'),
      DROIDEX_HISTORY_DIR: join(temporaryHome, '.factory', 'droidex'),
      DROID_PATH: falseExecutable,
      CLAUDE_PATH: falseExecutable,
      CODEX_PATH: falseExecutable,
      CLAUDE_CONFIG_DIR: join(temporaryHome, '.claude'),
      CODEX_HOME: join(temporaryHome, '.codex'),
      FACTORY_API_KEY: '',
      ELECTRON_RUN_AS_NODE: '1',
      BRIDGE_PORT: '0',
      BRIDGE_TOKEN: bridgeToken,
      CANVAS_ASSET_SECRET: 'release-verifier-canvas-asset-secret',
      BRIDGE_EXIT_ON_STDIN_CLOSE: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let bridge;
  try {
    await new Promise((resolveReady, rejectReady) => {
      let output = '';
      let errorOutput = '';
      let isReady = false;
      let didTimeout = false;
      const timeout = setTimeout(() => {
        didTimeout = true;
        child.kill('SIGKILL');
      }, packagedRuntimeStartupTimeoutMs);
      const rejectStartup = (error) => {
        clearTimeout(timeout);
        rejectReady(error);
      };
      child.stdout.on('data', (chunk) => {
        output += chunk.toString('utf8');
        const port = output.match(/(?:^|\n)SIDECAR_READY (\d+)(?:\n|$)/)?.[1];
        if (bridge || !port) return;
        bridge = new globalThis.WebSocket(
          `ws://127.0.0.1:${port}/?token=${bridgeToken}&bridgeProtocol=${BRIDGE_PROTOCOL_VERSION}`,
        );
        bridge.addEventListener('open', () => {
          bridge.send(JSON.stringify({ type: 'sessions.list' }));
        });
        bridge.addEventListener('message', ({ data }) => {
          let message;
          try {
            message = JSON.parse(data);
          } catch {
            rejectStartup(new Error('packaged bridge sent invalid JSON'));
            return;
          }
          if (message?.type === 'error') {
            rejectStartup(new Error(`packaged bridge error: ${message.message}`));
            return;
          }
          if (
            isReady ||
            message?.type !== 'events.batch' ||
            !Array.isArray(message.events) ||
            !message.events.some((entry) => entry?.event?.type === 'sessions.list')
          )
            return;
          isReady = true;
          bridge.close();
          child.stdin.end();
        });
        bridge.addEventListener('error', () => {
          rejectStartup(new Error('packaged bridge connection failed'));
        });
        bridge.addEventListener('close', () => {
          if (!isReady) rejectStartup(new Error('packaged bridge closed before sessions.list'));
        });
      });
      child.stderr.on('data', (chunk) => {
        errorOutput += chunk.toString('utf8');
      });
      child.once('error', rejectStartup);
      child.once('exit', (code, signal) => {
        clearTimeout(timeout);
        if (didTimeout) {
          rejectReady(new Error(`packaged sidecar timed out: ${errorOutput}`));
          return;
        }
        if (!isReady || code !== 0) {
          rejectReady(
            new Error(
              `packaged sidecar exited before a clean shutdown (code=${String(code)}, signal=${String(signal)}): ${errorOutput}`,
            ),
          );
          return;
        }
        resolveReady();
      });
    });

    assert(statSync(databasePath).isFile(), 'sidecar did not create the canonical SQLite index');
    const sqliteResult = execFileSync(
      paths.executablePath,
      [
        '-e',
        `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(databasePath)}, { readOnly: true }); const version = db.prepare('PRAGMA user_version').get().user_version; const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map((row) => row.name); console.log(JSON.stringify({ version, tables })); db.close();`,
      ],
      { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
    ).trim();
    const sqliteState = JSON.parse(sqliteResult);
    assert(sqliteState.version === 5, 'SQLite schema version is not canonical');
    assert(sqliteState.tables.includes('app_sessions'), 'SQLite app_sessions table is missing');
    assert(sqliteState.tables.includes('child_sessions'), 'SQLite child_sessions table is missing');

    const shell = platform === 'win32' ? 'cmd.exe' : '/usr/bin/true';
    const shellArgs = platform === 'win32' ? ['/c', 'exit', '0'] : [];
    const nativeDependencyResult = execFileSync(
      paths.executablePath,
      [
        '-e',
        `const { createRequire } = require('node:module'); const appRequire = createRequire(${JSON.stringify(join(paths.asarPath, 'package.json'))}); const pty = appRequire('node-pty'); const child = pty.spawn(${JSON.stringify(shell)}, ${JSON.stringify(shellArgs)}, { name: 'xterm-color', cols: 80, rows: 24, cwd: ${JSON.stringify(tmpdir())}, env: { PATH: process.env.PATH || '' } }); const timeout = setTimeout(() => process.exit(2), 5000); child.onExit(({ exitCode }) => { clearTimeout(timeout); console.log(exitCode); });`,
      ],
      { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
    ).trim();
    assert(nativeDependencyResult === '0', 'packaged node-pty failed to spawn');
  } finally {
    bridge?.close();
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGKILL');
      await new Promise((resolveExit) => {
        const timeout = setTimeout(resolveExit, 5000);
        child.once('exit', () => {
          clearTimeout(timeout);
          resolveExit();
        });
      });
    }
    rmSync(temporaryHome, { recursive: true, force: true });
  }
}

const expectedAssets = [target.installer, ...target.extraAssets, target.metadata];
for (const asset of expectedAssets) {
  assert(statSync(join(releaseDirectory, asset)).isFile(), `missing ${asset}`);
}
assertNoPrivateBuildFiles(expectedAssets, 'release assets');
verifyUpdateMetadata();
const packaged = verifyPackagedApp();
if (!staticOnly) await smokePackagedRuntime(packaged);
console.log(
  `Verified DROIDEX ${packageJson.version} ${target.label} release${staticOnly ? ' assets statically' : ''}.`,
);
