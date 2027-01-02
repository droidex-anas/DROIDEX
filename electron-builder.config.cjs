// electron-builder config for DROIDEX.
//
// Produces website DMGs plus the ZIP/update metadata consumed by electron-updater.
// Free releases use a stable self-signed identity when configured. Developer ID
// releases fail closed unless signing and notarization credentials are present.
// Windows packages are unsigned test builds.

const process = require('node:process');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const isReleaseBuild = process.env.DROIDEX_RELEASE_BUILD === '1';
const isUnsignedReleaseBuild = process.env.DROIDEX_UNSIGNED_RELEASE_BUILD === '1';
const sparklePublicKey = 'czgsBI/YO7amJbwhZidZSO0j7LU5A4NsU0No9fDemWU=';
const sparkleFeedUrl =
  process.env.SPARKLE_FEED_URL ||
  'https://github.com/droidex-anas/DROIDEX/releases/latest/download/appcast.xml';
const sentryDsn = process.env.SENTRY_DSN_FILE
  ? fs.readFileSync(process.env.SENTRY_DSN_FILE, 'utf8').trim()
  : process.env.SENTRY_DSN || '';
// Only the release workflow stamps the release channel. Any other package gets no
// PostHog key, so the builds of people who work on DROIDEX are never counted.
// The key can only send events; it is public once the app ships.
const isReleaseChannel = process.env.DROIDEX_DISTRIBUTION_CHANNEL === 'release';
const posthog = isReleaseChannel
  ? {
      projectKey: (process.env.POSTHOG_PROJECT_KEY || '').trim(),
      host: (process.env.POSTHOG_HOST || '').trim(),
    }
  : {};
const hasSigningCredentials = Boolean(process.env.CSC_LINK || process.env.APPLE_SIGNING_IDENTITY);
const selfSignedIdentity = isReleaseBuild ? '' : process.env.DROIDEX_SELF_SIGNED_IDENTITY;
let identity = process.env.APPLE_SIGNING_IDENTITY || (process.env.CSC_LINK ? undefined : '-');
if (isUnsignedReleaseBuild || selfSignedIdentity) identity = selfSignedIdentity || '-';
const hasApiKeyCredentials = Boolean(
  process.env.APPLE_API_KEY &&
  path.isAbsolute(process.env.APPLE_API_KEY) &&
  path.extname(process.env.APPLE_API_KEY) === '.p8' &&
  process.env.APPLE_API_KEY_ID &&
  process.env.APPLE_API_ISSUER,
);
const canNotarize = Boolean(
  !isUnsignedReleaseBuild &&
  !selfSignedIdentity &&
  hasSigningCredentials &&
  ((process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID) ||
    hasApiKeyCredentials),
);
if (isReleaseBuild && !canNotarize) {
  throw new Error(
    'DROIDEX release builds require Developer ID signing and Apple notarization credentials (APPLE_API_KEY must be an absolute .p8 path).',
  );
}
if ((isReleaseBuild || isUnsignedReleaseBuild) && !sentryDsn) {
  throw new Error('DROIDEX release builds require SENTRY_DSN for crash and bug reporting.');
}
if (isReleaseBuild || isUnsignedReleaseBuild) {
  let isCanonicalSentryProject = false;
  try {
    const parsedSentryDsn = new URL(sentryDsn);
    isCanonicalSentryProject =
      parsedSentryDsn.origin === 'https://o4511166732304384.ingest.de.sentry.io' &&
      parsedSentryDsn.username.length > 0 &&
      parsedSentryDsn.password === '' &&
      parsedSentryDsn.pathname === '/4511850999185488';
  } catch {
    // The closed release validation below owns the user-facing error.
  }
  if (!isCanonicalSentryProject) {
    throw new Error('DROIDEX release builds require the canonical Sentry project destination.');
  }
}

if (isReleaseChannel && !(posthog.projectKey.startsWith('phc_') && posthog.host)) {
  throw new Error(
    'DROIDEX release-channel builds require POSTHOG_PROJECT_KEY (phc_…) and POSTHOG_HOST for usage counting.',
  );
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'app.droidex',
  productName: 'DROIDEX',
  forceCodeSigning: isReleaseBuild || Boolean(selfSignedIdentity),
  extraMetadata: {
    sentryDsn,
    posthog,
    sparkleFeedUrl,
    updateInstallMode: isReleaseBuild ? 'automatic' : 'sparkle',
    // Only these may remove the macOS permission entries of older releases (see
    // electron/macPermissions.cjs).
    isSignedRelease: (isReleaseBuild || isUnsignedReleaseBuild) && identity !== '-',
  },
  directories: {
    output: 'release',
    buildResources: 'assets/brand',
  },
  // An agent with a shell must not be able to start this app as anything but
  // itself: no plain-Node mode, no Node options or inspector, and no code but
  // the validated app.asar. Each would run the agent's code under the app's
  // Keychain identity, which unlocks every saved secret. Cookies are encrypted
  // with that identity too, or the browser's sign-ins would lie on disk as
  // plain text. That one cannot be turned off again: the cookies would be lost.
  electronFuses: {
    enableCookieEncryption: true,
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  files: [
    'package.json',
    'LICENSE',
    'NOTICE',
    'dist/**',
    'electron/**',
    '!electron/dist/simulator-engine/**',
    '!**/*.test.*',
    '!**/*.map',
  ],
  asarUnpack: ['node_modules/node-pty/**', 'node_modules/@napi-rs/canvas-*/**'],
  extraResources: [
    // The Electron host spawns the sidecar as resources/sidecar/dist/sidecar.mjs
    // (see sidecarEntry in electron/appPaths.cjs). The bundle is self-contained.
    { from: 'sidecar/dist', to: 'sidecar/dist', filter: ['**/*'] },
    // The Canvas compiler's own esbuild, Tailwind, PostCSS and React, staged
    // per architecture by tools/stage-canvas-runtime.mjs. The host passes the
    // parent directory to the sidecar as DROIDEX_CANVAS_RUNTIME_DIR, so a
    // packaged design compile never resolves outside it and never downloads
    // anything. `from` names the node_modules itself because electron-builder
    // drops a copied directory's own top-level node_modules.
    {
      from: 'sidecar/canvas-runtime/${arch}/node_modules',
      to: 'sidecar/canvas-runtime/node_modules',
      filter: ['**/*'],
    },
    // The manifest the compiler checks before it accepts a request. It sits
    // beside that node_modules rather than inside it, so it needs a file set of
    // its own; the one above cannot reach it.
    {
      from: 'sidecar/canvas-runtime/${arch}/manifest.json',
      to: 'sidecar/canvas-runtime/manifest.json',
    },
  ],
  npmRebuild: true,
  mac: {
    category: 'public.app-category.developer-tools',
    icon: 'electron/assets/icon.icns',
    // electron-builder adds these to the lists above.
    asarUnpack: ['node_modules/@droidex/sparkle-updater/**', 'electron/dist/simulator-trace/**'],
    extraFiles: [
      {
        from: 'vendor/sparkle/distribution/Sparkle.framework',
        to: 'Frameworks/Sparkle.framework',
      },
    ],
    extraResources: [
      {
        from: 'node_modules/agent-desktop/bin/agent-desktop-darwin-${arch}',
        to: 'agent-desktop/agent-desktop',
      },
      { from: 'electron/dist/simulator-engine', to: 'simulator-engine', filter: ['**/*'] },
    ],
    extendInfo: {
      NSDesktopFolderUsageDescription:
        'DROIDEX accesses Desktop projects only when you choose them for an agent session.',
      NSDocumentsFolderUsageDescription:
        'DROIDEX accesses Documents projects only when you choose them for an agent session.',
      NSDownloadsFolderUsageDescription:
        'DROIDEX accesses downloaded project files only when you choose them for an agent session.',
      NSAppleEventsUsageDescription:
        'An agent in DROIDEX wants to control another app for the task you gave it.',
      NSMicrophoneUsageDescription:
        'DROIDEX uses the microphone only while you hold a voice conversation with an agent.',
      SUFeedURL: sparkleFeedUrl,
      SUPublicEDKey: sparklePublicKey,
      SUEnableAutomaticChecks: true,
      SUAllowsAutomaticUpdates: false,
      SUAutomaticallyUpdate: false,
      SUEnableSystemProfiling: false,
      SUVerifyUpdateBeforeExtraction: true,
      SURequireSignedFeed: true,
      SUSignedFeedFailureExpirationInterval: 0,
    },
    // electron-builder accepts trusted non-Apple certificates by explicit name.
    identity,
    // Every build runs hardened, so no other program can inject code into the
    // app or attach a debugger to it and act under its Keychain identity.
    hardenedRuntime: true,
    // Signing takes a separate codesign run for each file. These are not code, and
    // the signature of the bundle around them covers them, so they need none.
    signIgnore: ['\\.(nib|pak|png|strings)$'],
    timestamp: isUnsignedReleaseBuild || selfSignedIdentity ? 'none' : undefined,
    entitlements: 'assets/brand/entitlements.mac.plist',
    entitlementsInherit: 'assets/brand/entitlements.mac.plist',
    target: [{ target: 'dmg' }, { target: 'zip' }],
    artifactName: `droidex-\${arch}.\${ext}`,
    notarize: canNotarize,
  },
  dmg: {
    icon: 'electron/assets/icon.icns',
    background: 'assets/brand/dmg-background.png',
    window: { width: 760, height: 330 },
    iconSize: 96,
    contents: [
      { x: 180, y: 165, type: 'file' },
      { x: 420, y: 165, type: 'link', path: '/Applications' },
      {
        x: 650,
        y: 165,
        type: 'link',
        name: 'Open Privacy & Security',
        path: '/System/Library/PreferencePanes/Security.prefPane',
      },
    ],
    artifactName: `droidex-\${arch}.\${ext}`,
  },
  win: {
    icon: 'electron/assets/icon.ico',
    target: [
      { target: 'nsis', arch: ['x64'] },
      { target: 'portable', arch: ['x64'] },
    ],
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    artifactName: `droidex-setup-\${arch}.\${ext}`,
  },
  portable: {
    artifactName: `droidex-portable-\${arch}.\${ext}`,
  },
  publish: {
    provider: 'github',
    owner: 'droidex-anas',
    repo: 'DROIDEX',
    releaseType: 'release',
  },
};
