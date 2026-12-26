const test = require('node:test');
const assert = require('node:assert/strict');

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
  'SENTRY_DSN',
  'SENTRY_DSN_FILE',
  'SPARKLE_FEED_URL',
];

function loadConfig(environment) {
  const previous = new Map(appleEnvironmentKeys.map((key) => [key, process.env[key]]));
  for (const key of appleEnvironmentKeys) delete process.env[key];
  Object.assign(process.env, environment);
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
