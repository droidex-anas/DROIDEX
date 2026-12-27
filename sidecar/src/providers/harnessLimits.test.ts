import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { AccountUsage } from './accountUsage.js';
import { sessionSummary } from '../testing/sessionSummaryFixture.js';
import { HarnessLimits } from './harnessLimits.js';
import { storedDroidLogin } from '../testing/storedDroidLogin.js';
import { readFactoryUsage } from './droid/factoryUsage.js';

const windowEnd = new Date(Date.now() + 2 * 60 * 60_000).toISOString();

test('check_limits shares cached windows and reads each Droid login with its own credential', async (t) => {
  const altToken = token(60 * 60);
  await signIn(t, 'DROIDEX_ALT_HOME', altToken, 'org-alt');
  await signIn(t, 'DROIDEX_ALT2_HOME', token(-60), 'org-alt2');
  // Factory answers a login token only for the organization it names.
  t.mock.method(globalThis, 'fetch', (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const authorization = headers.get('authorization');
    if (authorization === 'Bearer main-key')
      return Promise.resolve(
        Response.json({
          usesTokenRateLimitsBilling: true,
          overagePreference: 'extraUsage',
          extraUsageAllowed: true,
          extraUsageBalanceCents: 250,
          limits: {
            standard: { fiveHour: { usedPercent: 15, windowEnd }, monthly: { usedPercent: 40 } },
          },
        }),
      );
    if (authorization === `Bearer ${altToken}` && headers.get('x-factory-org-id') === 'org-alt')
      return Promise.resolve(
        Response.json({
          usesTokenRateLimitsBilling: true,
          overagePreference: 'droidCore',
          limits: {
            standard: { weekly: { usedPercent: 100, windowEnd } },
            core: { weekly: { usedPercent: 22, windowEnd } },
          },
        }),
      );
    return Promise.resolve(new Response(null, { status: 401 }));
  });

  let reads = 0;
  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: (provider, signal) => {
      reads += 1;
      if (provider === 'droid') return readFactoryUsage('main-key', signal);
      return Promise.resolve({
        meters: [
          { id: 'five', window: 'five_hour', usedPercent: provider === 'codex' ? 80 : 81 },
          { id: 'week', window: 'weekly', usedPercent: 89 },
        ],
      });
    },
    emit: () => undefined,
  });
  t.after(() => usage.close());
  const limits = new HarnessLimits(
    usage,
    () => true,
    () => true,
    storedDroidLogin,
  );
  const [{ harnesses }, droid] = await Promise.all([limits.read(), limits.read('droid')]);
  assert.deepEqual(
    droid.harnesses.map((row) => row.profile),
    ['main', 'alt', 'alt2'],
  );
  const [main, alt, alt2] = droid.harnesses;
  assert.match(main.note ?? '', /extra usage balance/);
  assert.equal(main.five_hour_used_pct, 15);
  assert.equal(main.five_hour_resets_at, windowEnd);
  assert.deepEqual(main.extra, { kind: 'extra_balance', cents: 250 });
  assert.deepEqual(
    main.windows.map(({ pool, window, used_pct }) => [pool, window, used_pct]),
    [
      ['Standard', 'five_hour', 15],
      ['Standard', 'monthly', 40],
    ],
  );
  assert.equal(alt.state, 'over');
  assert.equal(alt.weekly_used_pct, 100);
  assert.deepEqual(
    alt.windows.map(({ pool, window, used_pct, resets_at }) => [pool, window, used_pct, resets_at]),
    [
      ['Standard', 'weekly', 100, windowEnd],
      ['Droid Core', 'weekly', 22, windowEnd],
    ],
  );
  assert.match(alt.note ?? '', /Droid Core model/);
  // Its token ran out and was not renewed, which does not sign it out.
  assert.equal(alt2.signed_in, true);
  assert.equal(alt2.state, 'unknown');
  assert.deepEqual(
    harnesses.slice(3).map(({ harness, state }) => [harness, state]),
    [
      ['claude', 'near'],
      ['codex', 'room'],
      ['devin', 'unknown'],
      ['opencode', 'unknown'],
      ['copilot', 'unknown'],
      ['grok', 'unknown'],
      ['antigravity', 'unknown'],
    ],
  );
  await limits.read();
  assert.equal(reads, 3);
});

test('check_limits refreshes after one minute and names a harness switch at the weekly threshold', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  let reads = 0;
  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: () =>
      Promise.resolve({ meters: [{ id: 'week', window: 'weekly', usedPercent: 89 + reads++ }] }),
    emit: () => undefined,
  });
  t.after(() => usage.close());
  const limits = new HarnessLimits(
    usage,
    () => true,
    () => false,
    storedDroidLogin,
  );
  const read = async () => (await limits.read('codex')).harnesses[0];
  assert.equal((await read()).state, 'room');
  t.mock.timers.tick(59_999);
  assert.equal((await read()).weekly_used_pct, 89);
  limits.modelChanged(sessionSummary({ provider: 'codex' }), {
    from: 'large',
    to: 'small',
    cause: 'harness',
  });
  t.mock.timers.tick(1);
  const refreshed = await read();
  assert.equal(refreshed.state, 'near');
  assert.equal(refreshed.weekly_used_pct, 90);
  assert.equal(refreshed.note, 'Codex moved to small.');
  assert.equal(reads, 2);
});

test('HarnessLimits exposes observedAt, afterStandard, unmetered status and supports immediate refresh', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(10_000);
  let codexReads = 0;
  let droidReads = 0;
  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: (provider) => {
      if (provider === 'codex') {
        codexReads += 1;
        return Promise.resolve({
          meters: [{ id: 'five', window: 'five_hour', usedPercent: 10 * codexReads }],
        });
      }
      droidReads += 1;
      return Promise.resolve({
        afterStandard: 'droid_core',
        meters: [
          { id: 'standard_weekly', window: 'weekly', usedPercent: 100 },
          { id: 'core_weekly', window: 'weekly', model: 'Droid Core', usedPercent: 25 },
        ],
      });
    },
    emit: () => undefined,
  });
  t.after(() => usage.close());
  const limits = new HarnessLimits(
    usage,
    (provider) => provider === 'codex' || provider === 'opencode',
    () => true,
    storedDroidLogin,
  );

  const first = (await limits.read('codex')).harnesses[0];
  assert.equal(first.observedAt, 10_000);
  assert.equal(first.windows[0]?.observedAt, 10_000);

  // Rereading within one minute preserves the original observation timestamp.
  t.mock.timers.tick(5_000);
  const cached = (await limits.read('codex')).harnesses[0];
  assert.equal(cached.observedAt, 10_000);
  assert.equal(codexReads, 1);

  // Immediate refresh forces a fresh sample without touching other harnesses.
  const immediate = (await limits.read('codex', { immediate: true })).harnesses[0];
  assert.equal(immediate.observedAt, 15_000);
  assert.equal(immediate.five_hour_used_pct, 20);
  assert.equal(codexReads, 2);
  assert.equal(droidReads, 0);

  const droid = (await limits.read('droid', { profile: 'main' })).harnesses;
  assert.equal(droid.length, 1);
  assert.equal(droid[0]?.afterStandard, 'droid_core');
  assert.equal(droid[0]?.observedAt, 15_000);

  const opencode = (await limits.read('opencode')).harnesses[0];
  assert.equal(opencode.unavailable, 'no_plan_limits');
  const devin = (await limits.read('devin')).harnesses[0];
  assert.equal(devin.signed_in, false);
  assert.equal(devin.unavailable, undefined);
});

test('HarnessLimits omits observedAt on cached Claude readings and preserves shared Droid meters as pool null', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(50_000);
  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: (provider) => {
      if (provider === 'claude') {
        return Promise.resolve({
          meters: [{ id: 'five_hour', window: 'five_hour', usedPercent: 12 }],
          covers: ['five_hour', 'seven_day'],
        });
      }
      return Promise.resolve({
        afterStandard: 'extra_usage',
        extra: { kind: 'extra_balance', cents: 400 },
        meters: [
          { id: 'standard_fiveHour', window: 'five_hour', usedPercent: 100 },
          { id: 'core_weekly', window: 'weekly', model: 'Droid Core', usedPercent: 20 },
          { id: 'account_monthly', window: 'monthly', usedPercent: 95 },
        ],
      });
    },
    emit: () => undefined,
  });
  t.after(() => usage.close());
  const limits = new HarnessLimits(
    usage,
    (provider) => provider === 'claude',
    () => true,
    storedDroidLogin,
  );

  const claude = (await limits.read('claude', { immediate: true })).harnesses[0];
  assert.equal(claude.observedAt, undefined);
  assert.equal(claude.windows[0]?.observedAt, undefined);

  const droid = (await limits.read('droid', { profile: 'main', immediate: true })).harnesses[0];
  assert.deepEqual(
    droid.windows.map(({ pool, window, used_pct }) => [pool, window, used_pct]),
    [
      ['Standard', 'five_hour', 100],
      ['Droid Core', 'weekly', 20],
      [null, 'monthly', 95],
    ],
  );
});

// A login sealed the way Droid seals one beside its key file.
async function signIn(
  t: TestContext,
  homeVariable: 'DROIDEX_ALT_HOME' | 'DROIDEX_ALT2_HOME',
  accessToken: string,
  organizationId: string,
) {
  const home = await mkdtemp(join(tmpdir(), 'droidex-usage-'));
  t.after(async () => {
    delete process.env[homeVariable];
    await rm(home, { recursive: true, force: true });
  });
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const login = JSON.stringify({
    access_token: accessToken,
    active_organization_id: organizationId,
  });
  const ciphertext = Buffer.concat([cipher.update(login), cipher.final()]);
  const sealed = [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64'));
  await mkdir(join(home, '.factory'));
  await writeFile(join(home, '.factory', 'auth.v2.key'), key.toString('base64'));
  await writeFile(join(home, '.factory', 'auth.v2.file'), sealed.join(':'));
  process.env[homeVariable] = home;
}

function token(expiresInSeconds: number): string {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return `header.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.signature`;
}
