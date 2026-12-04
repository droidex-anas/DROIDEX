const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const sparkleBridgeSource = require('node:fs').readFileSync(
  join(__dirname, '..', 'native', 'sparkle-updater', 'src', 'sparkle_updater.mm'),
  'utf8',
);
const releaseWorkflowSource = require('node:fs').readFileSync(
  join(__dirname, '..', '.github', 'workflows', 'release-desktop.yml'),
  'utf8',
);
const canonicalSentryDsn = 'https://public@o4511166732304384.ingest.de.sentry.io/4511850999185488';

const ciNotarization = {
  CSC_LINK: 'base64-certificate',
  APPLE_API_KEY: '/tmp/AuthKey.p8',
  APPLE_API_KEY_ID: 'KEYID',
  APPLE_API_ISSUER: 'ISSUER',
};

const configPath = require.resolve('../electron-builder.config.cjs');
const appleEnvironmentKeys = [
  'APPLE_SIGNING_IDENTITY',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'CSC_LINK',
  'DROIDEX_RELEASE_BUILD',
  'DROIDEX_UNSIGNED_RELEASE_BUILD',
  'DROIDEX_TARGET_PLATFORM',
  'SENTRY_DSN',
  'SENTRY_DSN_FILE',
  'SPARKLE_FEED_URL',
];

function loadConfig(environment) {
  const previous = new Map(appleEnvironmentKeys.map((key) => [key, process.env[key]]));
  for (const key of appleEnvironmentKeys) delete process.env[key];
  Object.assign(process.env, { DROIDEX_TARGET_PLATFORM: 'darwin' }, environment);
  delete require.cache[configPath];
  try {
    return require(configPath);
  } finally {
    delete require.cache[configPath];
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('free mac builds use ad-hoc signing and never attempt notarization', () => {
  const config = loadConfig({
    APPLE_ID: 'developer@example.com',
    APPLE_APP_SPECIFIC_PASSWORD: 'password',
    APPLE_TEAM_ID: 'TEAMID',
  });

  assert.equal(config.mac.identity, '-');
  assert.equal(config.mac.notarize, false);
  assert.equal(config.extraMetadata.updateInstallMode, 'sparkle');
  assert.equal(config.extraMetadata.sparkleFeedUrl, config.mac.extendInfo.SUFeedURL);
  assert.equal(config.mac.extendInfo.SUPublicEDKey, 'czgsBI/YO7amJbwhZidZSO0j7LU5A4NsU0No9fDemWU=');
  assert.match(config.mac.extendInfo.SUFeedURL, /droidex-releases\/releases\/latest/);
  assert.equal(config.mac.extendInfo.SURequireSignedFeed, true);
  assert.equal(config.mac.extendInfo.SUVerifyUpdateBeforeExtraction, true);
  assert.equal(config.mac.extendInfo.SUEnableAutomaticChecks, true);
  assert.equal(config.mac.extendInfo.SUAllowsAutomaticUpdates, false);
  assert.equal(config.mac.extendInfo.SUAutomaticallyUpdate, false);
  assert.equal(config.mac.extendInfo.SUEnableSystemProfiling, false);
  assert.deepEqual(config.extraFiles, [
    {
      from: 'vendor/sparkle/distribution/Sparkle.framework',
      to: 'Frameworks/Sparkle.framework',
    },
  ]);
});

test('Windows and Linux packages use electron-updater without Sparkle resources', () => {
  for (const [platform, artifactName] of [
    ['win32', 'droidex-windows-${arch}.${ext}'],
    ['linux', 'droidex-linux-x64.${ext}'],
  ]) {
    const config = loadConfig({ DROIDEX_TARGET_PLATFORM: platform });

    assert.equal(config.extraMetadata.updateInstallMode, 'automatic');
    assert.deepEqual(config.extraFiles, []);
    assert.equal(config[platform === 'win32' ? 'win' : 'linux'].artifactName, artifactName);
  }

  const windows = loadConfig({ DROIDEX_TARGET_PLATFORM: 'win32' });
  assert.equal(windows.win.executableName, 'DROIDEX');
  assert.equal(windows.nsis.oneClick, false);
  assert.equal(windows.nsis.perMachine, false);

  const linux = loadConfig({ DROIDEX_TARGET_PLATFORM: 'linux' });
  assert.equal(linux.linux.executableName, 'droidex');
  assert.equal(linux.linux.syncDesktopName, true);
  assert.deepEqual(linux.linux.target, [{ target: 'AppImage', arch: ['x64'] }]);
});

test('unsigned architecture builds select their matching Sparkle feed', () => {
  const config = loadConfig({
    SPARKLE_FEED_URL:
      'https://github.com/droidex-anas/droidex-releases/releases/latest/download/appcast-arm64.xml',
  });

  assert.match(config.mac.extendInfo.SUFeedURL, /appcast-arm64\.xml$/);
  assert.equal(config.extraMetadata.sparkleFeedUrl, config.mac.extendInfo.SUFeedURL);
});

test('existing mac installs keep the stable application and updater identity', () => {
  const config = loadConfig({});

  assert.equal(config.appId, 'app.droidex');
  assert.equal(config.productName, 'DROIDEX');
  assert.equal(config.mac.artifactName, 'droidex-${arch}.${ext}');
  assert.equal(config.dmg.artifactName, 'droidex-${arch}.${ext}');
  assert.deepEqual(
    config.mac.target.map((target) => target.target),
    ['dmg', 'zip'],
  );
  assert.match(config.mac.extendInfo.SUFeedURL, /droidex-releases\/releases\/latest/);
  assert.equal(config.mac.extendInfo.SUPublicEDKey, 'czgsBI/YO7amJbwhZidZSO0j7LU5A4NsU0No9fDemWU=');
});

test('Developer ID or CI certificate credentials enable notarization', () => {
  const developerId = loadConfig({
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example (TEAMID)',
    APPLE_ID: 'developer@example.com',
    APPLE_APP_SPECIFIC_PASSWORD: 'password',
    APPLE_TEAM_ID: 'TEAMID',
  });
  assert.equal(developerId.mac.notarize, true);

  const ci = loadConfig(ciNotarization);
  assert.equal(ci.mac.identity, undefined);
  assert.equal(ci.mac.notarize, true);
});

test('release builds refuse missing or non-canonical signing and crash reporting', () => {
  const release = { DROIDEX_RELEASE_BUILD: '1', ...ciNotarization };
  const refused = [
    [
      { DROIDEX_RELEASE_BUILD: '1' },
      /require Developer ID signing and Apple notarization credentials/,
    ],
    [release, /require SENTRY_DSN/],
    [
      { ...release, APPLE_API_KEY: 'base64-api-key', SENTRY_DSN: canonicalSentryDsn },
      /APPLE_API_KEY must be an absolute .p8 path/,
    ],
    // A DSN for another host, project, key, or port is not the canonical Sentry project.
    ...[
      'https://public@example.invalid/4511850999185488',
      'https://public@o4511166732304384.ingest.de.sentry.io/999',
      'https://o4511166732304384.ingest.de.sentry.io/4511850999185488',
      'https://public@o4511166732304384.ingest.de.sentry.io:444/4511850999185488',
    ].map((dsn) => [{ ...release, SENTRY_DSN: dsn }, /canonical Sentry project/]),
  ];
  for (const [environment, message] of refused) {
    assert.throws(() => loadConfig(environment), message);
  }
});

test('release builds emit canonical update artifacts', () => {
  const config = loadConfig({
    DROIDEX_RELEASE_BUILD: '1',
    ...ciNotarization,
    SENTRY_DSN: canonicalSentryDsn,
  });

  assert.equal(config.forceCodeSigning, true);
  assert.equal(config.extraMetadata.updateInstallMode, 'automatic');
  assert.deepEqual(
    config.mac.target.map((target) => target.target),
    ['dmg', 'zip'],
  );
  assert.deepEqual(config.publish, {
    provider: 'github',
    owner: 'droidex-anas',
    repo: 'droidex-releases',
    releaseType: 'release',
  });
});

test('unsigned release builds load crash reporting configuration from a protected file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'droidex-builder-config-'));
  const dsnPath = join(directory, 'sentry-dsn');
  writeFileSync(dsnPath, `${canonicalSentryDsn}\n`, { mode: 0o600 });

  try {
    const config = loadConfig({
      DROIDEX_UNSIGNED_RELEASE_BUILD: '1',
      SENTRY_DSN_FILE: dsnPath,
    });
    assert.equal(config.extraMetadata.sentryDsn, canonicalSentryDsn);
    assert.equal(config.extraMetadata.updateInstallMode, 'sparkle');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('macOS protected project folders have truthful permission descriptions', () => {
  const config = loadConfig({});

  assert.match(config.mac.extendInfo.NSDesktopFolderUsageDescription, /choose them/);
  assert.match(config.mac.extendInfo.NSDocumentsFolderUsageDescription, /choose them/);
  assert.match(config.mac.extendInfo.NSDownloadsFolderUsageDescription, /choose them/);
  assert.equal(config.mac.extendInfo.NSCameraUsageDescription, undefined);
  assert.match(config.mac.extendInfo.NSMicrophoneUsageDescription, /voice conversation/);
});

test('website DMG includes a direct Privacy & Security shortcut', () => {
  const config = loadConfig({});

  assert.deepEqual(config.dmg.window, { width: 760, height: 330 });
  assert.deepEqual(config.dmg.contents, [
    { x: 180, y: 165, type: 'file' },
    { x: 420, y: 165, type: 'link', path: '/Applications' },
    {
      x: 650,
      y: 165,
      type: 'link',
      name: 'Open Privacy & Security',
      path: '/System/Library/PreferencePanes/Security.prefPane',
    },
  ]);
});

test('Sparkle checks in the background but never downloads updates automatically', () => {
  assert.match(sparkleBridgeSource, /setAutomaticallyChecksForUpdates:"\), enableBackgroundChecks/);
  assert.match(sparkleBridgeSource, /setAutomaticallyDownloadsUpdates:"\), NO/);
  assert.doesNotMatch(
    sparkleBridgeSource,
    /setAutomaticallyDownloadsUpdates:"\), enableBackgroundChecks/,
  );
});

test('release automation publishes only verified desktop assets', () => {
  assert.match(releaseWorkflowSource, /DROIDEX_UNSIGNED_RELEASE_BUILD: '1'/);
  assert.match(releaseWorkflowSource, /test -f "docs\/releases\/\$GITHUB_REF_NAME\.md"/);
  assert.match(releaseWorkflowSource, /--notes-file "docs\/releases\/\$GITHUB_REF_NAME\.md"/);
  assert.match(
    releaseWorkflowSource,
    /SPARKLE_PRIVATE_KEY: \$\{\{ secrets\.SPARKLE_PRIVATE_KEY \}\}/,
  );
  assert.match(releaseWorkflowSource, /test "sha256:\$LOCAL_DIGEST" = "\$REMOTE_DIGEST"/);
  assert.match(releaseWorkflowSource, /for attempt in \{1\.\.13\}/);
  assert.match(releaseWorkflowSource, /Release attestation was not available after 60 seconds/);
  assert.match(releaseWorkflowSource, /droidex-windows-x64\.exe/);
  assert.match(releaseWorkflowSource, /droidex-windows-x64\.exe\.blockmap/);
  assert.match(releaseWorkflowSource, /droidex-linux-x64\.AppImage/);
  assert.match(releaseWorkflowSource, /latest\.yml/);
  assert.match(releaseWorkflowSource, /latest-linux\.yml/);
  assert.match(releaseWorkflowSource, /release:verify:desktop -- release win32/);
  assert.match(releaseWorkflowSource, /release:verify:desktop -- release linux/);
  assert.doesNotMatch(releaseWorkflowSource, /release\/latest-mac\.yml/);
});
