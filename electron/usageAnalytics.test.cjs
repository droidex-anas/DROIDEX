const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, readdir, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createUsageAnalytics } = require('./usageAnalytics.cjs');

async function installation(t) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'droidex-usage-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const sent = [];
  const clock = { now: new Date(2026, 11, 25, 9) };
  const network = { answer: async () => ({ ok: true, status: 200 }) };
  /** A fresh run of the app over the same userData. */
  const launch = (overrides = {}) => {
    const analytics = createUsageAnalytics({
      app: { getPath: () => userData, getVersion: () => '1.8.0' },
      projectKey: 'phc_test',
      host: 'https://us.i.posthog.com',
      env: {},
      now: () => clock.now,
      logError: () => undefined,
      fetch: async (url, request) => {
        const response = await network.answer(request);
        sent.push({ url: String(url), ...JSON.parse(request.body) });
        return response;
      },
      ...overrides,
    });
    analytics.notePriorInstall();
    return analytics;
  };
  return { userData, sent, clock, network, launch };
}

test('an event carries the random id and build facts, and nothing else', async (t) => {
  const { sent, launch } = await installation(t);
  await launch().reportActive();
  assert.deepEqual(Object.keys(sent[0]).sort(), [
    'api_key',
    'distinct_id',
    'event',
    'properties',
    'url',
  ]);
  assert.deepEqual(Object.keys(sent[0].properties).sort(), [
    '$geoip_disable',
    '$process_person_profile',
    'app_version',
    'architecture',
    'new_install',
    'platform',
  ]);
});

test('a build without a key and the environment switch send nothing', async (t) => {
  const { userData, sent, launch } = await installation(t);
  await launch({ projectKey: undefined }).reportActive();
  await launch({ env: { DROIDEX_DISABLE_USAGE_ANALYTICS: '1' } }).reportActive();
  assert.equal(sent.length, 0);
  assert.deepEqual(await readdir(userData), []);
});

test('turning it off stops a report on its way and deletes the id', async (t) => {
  const { userData, sent, network, launch } = await installation(t);
  const analytics = launch();
  let onTheWay;
  const started = new Promise((resolve) => (onTheWay = resolve));
  network.answer = ({ signal }) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
      onTheWay();
    });
  const report = analytics.reportActive();
  await started;
  await analytics.setEnabled(false);
  await report;
  assert.equal(sent.length, 0);
  assert.deepEqual(await readdir(userData), ['usage-analytics-preferences.json']);

  network.answer = async () => ({ ok: true, status: 200 });
  await analytics.reportActive();
  await launch().reportActive();
  assert.equal(sent.length, 0);

  await analytics.setEnabled(true);
  await analytics.reportActive();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].properties.new_install, false);
  const stored = JSON.parse(await readFile(path.join(userData, 'usage-analytics.json'), 'utf8'));
  assert.equal(stored.installationId, sent[0].distinct_id);
});
