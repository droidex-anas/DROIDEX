const { app } = require('electron');
const path = require('node:path');

function appRoot() {
  // Packaged app files (renderer dist, electron/) live inside app.asar, which
  // Electron resolves transparently for loadFile/loadURL.
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar')
    : path.resolve(__dirname, '..');
}

function sidecarEntry() {
  // The sidecar ships as an extraResource beside the asar so it can be spawned
  // as a plain Node script; an asar path would not survive as a child cwd/argv.
  if (!app.isPackaged && process.env.SIDECAR_ENTRY) return process.env.SIDECAR_ENTRY;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'sidecar/dist/sidecar.mjs')
    : path.join(appRoot(), 'sidecar/dist/sidecar.mjs');
}

function canvasRuntimeDir() {
  // The design compiler's esbuild, Tailwind, PostCSS and React ship beside the
  // sidecar bundle (electron-builder.config.cjs). A checkout stages no runtime,
  // so the sidecar keeps resolving them from its own node_modules.
  return app.isPackaged ? path.join(process.resourcesPath, 'sidecar/canvas-runtime') : undefined;
}

// The program behind agents' computer use. Its cursor only starts from a file
// with this name or the package's own.
function agentDesktop() {
  if (process.platform !== 'darwin') return undefined;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'agent-desktop/agent-desktop')
    : path.join(appRoot(), `node_modules/agent-desktop/bin/agent-desktop-darwin-${process.arch}`);
}

// Beside the asar, so that its native library is signed with the app and the
// system can start its helper for folding iPhones.
function simulatorEngine() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'simulator-engine/engine.mjs')
    : path.join(__dirname, 'dist/simulator-engine/engine.mjs');
}

function sidecarCwd() {
  return app.isPackaged ? process.resourcesPath : appRoot();
}

function readBuildMetadata() {
  if (!app.isPackaged) {
    return {
      sentryDsn: process.env.SENTRY_DSN || '',
      sparkleFeedUrl: process.env.SPARKLE_FEED_URL || '',
      updateInstallMode: 'sparkle',
      isSignedRelease: false,
      posthog: {},
    };
  }
  try {
    const metadata = require(path.join(app.getAppPath(), 'package.json'));
    return {
      sentryDsn: typeof metadata.sentryDsn === 'string' ? metadata.sentryDsn : '',
      sparkleFeedUrl: typeof metadata.sparkleFeedUrl === 'string' ? metadata.sparkleFeedUrl : '',
      updateInstallMode: metadata.updateInstallMode === 'automatic' ? 'automatic' : 'sparkle',
      isSignedRelease: metadata.isSignedRelease === true,
      posthog: metadata.posthog || {},
    };
  } catch {
    return {
      sentryDsn: '',
      sparkleFeedUrl: '',
      updateInstallMode: 'sparkle',
      isSignedRelease: false,
      posthog: {},
    };
  }
}

module.exports = {
  appRoot,
  sidecarEntry,
  canvasRuntimeDir,
  agentDesktop,
  simulatorEngine,
  sidecarCwd,
  readBuildMetadata,
};
