const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { mkdtemp, readFile, readdir, rm, writeFile } = fs;
const os = require('node:os');
const path = require('node:path');
const { createAnonymousIdentity } = require('./anonymousIdentity.cjs');
const { createDiagnostics } = require('./diagnostics.cjs');
const { createLinkedUser } = require('./linkedUser.cjs');
const { createUsageAnalytics } = require('./usageAnalytics.cjs');

async function installation(t) {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'droidex-usage-'));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const sent = [];
  const clock = { now: new Date(2026, 11, 25, 9) };
  const network = { answer: async () => ({ ok: true, status: 200 }) };
  /** A fresh run of the app over the same userData. */
  const launch = (overrides = {}) => {
    const app = { getPath: () => userData, getVersion: () => '1.8.0' };
    const identity = createAnonymousIdentity({
      app,
      fs: overrides.fs,
      now: () => clock.now,
      logError: assert.ifError,
    });
    const analytics = createUsageAnalytics({
      app,
      identity,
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
    identity.notePriorInstall();
    return { ...analytics, app, identity };
  };
  return { userData, sent, clock, network, launch };
}

test('an event carries the random ids, the linked PCs and build facts, and nothing else', async (t) => {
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
    'linked_pcs',
    'new_install',
    'pc_id',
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

test('an installation that already counts keeps its id as the user id', async (t) => {
  const { userData, sent, launch } = await installation(t);
  const installationId = '0b0e7a52-7d0c-4f0e-9a43-5d1f3f6f2a11';
  await writeFile(
    path.join(userData, 'usage-analytics.json'),
    JSON.stringify({
      version: 1,
      installationId,
      origin: 'new_install',
      createdAt: '2026-12-01T09:00:00.000Z',
      firstLaunchReportedAt: '2026-12-01T09:00:01.000Z',
      lastActiveDay: '2026-12-24',
    }),
  );
  // A read that fails for a moment must not replace the ID.
  let canRead = false;
  const analytics = launch({
    fs: {
      ...fs,
      readFile: async (file, encoding) => {
        if (!canRead && file.endsWith('usage-analytics.json'))
          throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
        return readFile(file, encoding);
      },
    },
  });
  await analytics.reportActive();
  assert.equal(sent.length, 0);
  canRead = true;
  await analytics.reportActive();
  assert.equal(sent[0].distinct_id, installationId);
  assert.equal(sent[0].properties.new_install, false);
  const pcId = sent[0].properties.pc_id;
  assert.equal((await launch().identity.stored()).pcId, pcId);
});

test('an id that counting deleted never reaches Sentry and cannot be linked to the next', async (t) => {
  const { clock, launch } = await installation(t);
  const { app, identity, setEnabled } = launch();
  const delivered = [];
  let transport;
  const diagnostics = createDiagnostics({
    app,
    identity,
    dsn: 'https://public@example.invalid/1',
    isCounting: async () => false,
    sentry: {
      init: (options) => (transport = options.transport({})),
      makeElectronOfflineTransport: (base) => base,
      makeElectronTransport: () => ({
        send: async (envelope) => {
          delivered.push(structuredClone(envelope));
          return { statusCode: 200 };
        },
      }),
    },
  });
  await diagnostics.initialize();
  const counted = await identity.current();
  const queued = () => [
    { trace: { trace_id: 'one-run' } },
    [
      [
        { type: 'event' },
        {
          user: { id: counted.installationId },
          tags: { pc_id: counted.pcId },
          contexts: { trace: { trace_id: 'one-run' } },
        },
      ],
    ],
  ];
  const session = (sid) => [{}, [[{ type: 'session' }, { sid, started: clock.now.toISOString() }]]];
  const begun = session('begun');
  await transport.send(begun);
  assert.equal(delivered.pop()[1][0][1].did, counted.installationId);
  clock.now = new Date(clock.now.getTime() + 1000);
  await setEnabled(false);
  await transport.send(queued());
  const { installationId, pcId } = await identity.stored();
  assert.notEqual(installationId, counted.installationId);
  assert.notEqual(pcId, counted.pcId);
  assert.deepEqual(delivered[0], [
    {},
    [[{ type: 'event' }, { user: { id: installationId }, tags: { pc_id: pcId }, contexts: {} }]],
  ]);
  // The same session again would carry its `sid` from the old ID to the new one.
  await transport.send(begun);
  assert.equal(delivered.length, 1);
  await transport.send(session('next'));
  assert.equal(delivered.pop()[1][0][1].did, installationId);

  await diagnostics.setAutomaticDiagnosticsEnabled(false);
  await assert.rejects(transport.send(queued()), /diagnostics are off/);
  assert.equal(delivered.length, 1);
  assert.equal(await identity.stored(), null);
});

test('counting stays off when a computer that was away brings older changes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const diagnostics = { automaticDiagnosticsPreference: async () => ({ enabled: false }) };
  const computer = async () => {
    const usageAnalytics = (await installation(t)).launch();
    const { identity } = usageAnalytics;
    const user = createLinkedUser({ identity, usageAnalytics, diagnostics });
    await identity.saveLink({ status: 'joined', idRound: 0, switchRound: 0 });
    const ask = (request) =>
      new Promise((resolve) =>
        user.answer({ type: 'linkedUser.request', request }, ({ result }) => {
          // It also says that something changed.
          if (result) resolve(result.user);
        }),
      );
    return {
      setCounting: (isOn) => user.changeHere('switchRound', () => usageAnalytics.setEnabled(isOn)),
      sync: (theirs) => ask({ op: 'sync', theirs }),
    };
  };
  const away = await computer();
  const here = await computer();
  await away.setCounting(false);
  await away.setCounting(true);
  t.mock.timers.tick(1000);
  await here.setCounting(false);

  assert.equal((await here.sync(await away.sync(null))).isCounting, false);
  assert.equal((await away.sync(await here.sync(null))).isCounting, false);
});
