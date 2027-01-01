const fs = require('node:fs/promises');
const path = require('node:path');
const { loadBooleanPreference, saveBooleanPreference } = require('./preferenceFile.cjs');

// Anonymous usage counting: one `app_active` event per PC on each day it is
// used, sent to PostHog. Daily, weekly and monthly users, new installations and
// versions in use are all read from that one event. The only identifiers are
// the random ones in anonymousIdentity.cjs.

const PREFERENCE_FILENAME = 'usage-analytics-preferences.json';
const SEND_TIMEOUT_MS = 10_000;

function createUsageAnalytics({
  app,
  identity,
  projectKey,
  host,
  logError,
  fs: fileSystem = fs,
  fetch: send = fetch,
  env = process.env,
  now = () => new Date(),
}) {
  const userDataFile = (name) => path.join(app.getPath('userData'), name);
  const isConfigured = Boolean(projectKey && host) && !isTurnedOffByEnvironment(env);
  let reportedDay = null;
  let optOut = new AbortController();
  // Reports and preference changes touch the same files, so they take turns.
  let work = Promise.resolve();

  function inTurn(task) {
    const done = work.then(task);
    work = done.catch(() => undefined);
    return done;
  }

  function preference() {
    return loadBooleanPreference({
      filePath: userDataFile(PREFERENCE_FILENAME),
      fs: fileSystem,
      fallback: true,
      invalidMessage: 'Usage analytics preference is invalid. Toggle it again in Settings.',
    });
  }

  async function setEnabled(enabled) {
    if (typeof enabled !== 'boolean')
      throw new Error('Usage analytics preference must be boolean.');
    // Applies at once: cuts off a report that is on its way or waiting its turn.
    if (enabled) optOut = new AbortController();
    else optOut.abort();
    await inTurn(async () => {
      await saveBooleanPreference({
        filePath: userDataFile(PREFERENCE_FILENAME),
        enabled,
        fs: fileSystem,
      });
      if (enabled) return;
      reportedDay = null;
      await identity.forget();
    });
    return { enabled };
  }

  /**
   * Counts this PC as used today. Runs whenever a window gets focus, so an app
   * left open for a week counts on the days someone returns to it. A report that
   * fails is tried again at the next focus. Never rejects.
   */
  async function reportActive() {
    if (!isConfigured || reportedDay === localDay(now())) return;
    try {
      await inTurn(sendToday);
    } catch (error) {
      if (error?.name !== 'AbortError') logError('Daily usage report skipped', error);
    }
  }

  async function sendToday() {
    const day = localDay(now());
    if (reportedDay === day || !(await preference()).enabled) return;
    const record = await identity.current();
    if (record.lastActiveDay !== day) {
      const content = await post(record);
      await identity.change((latest) => ({
        ...latest,
        firstLaunchReportedAt: latest.firstLaunchReportedAt ?? now().toISOString(),
        lastActiveDay: day,
      }));
      await identity.recordSent('appActive', record.installationId, content);
    }
    reportedDay = day;
  }

  async function post(record) {
    const event = {
      api_key: projectKey,
      event: 'app_active',
      distinct_id: record.installationId,
      properties: {
        app_version: app.getVersion(),
        platform: process.platform,
        architecture: process.arch,
        new_install: record.origin === 'new_install' && !record.firstLaunchReportedAt,
        pc_id: record.pcId,
        linked_pcs: record.linkedPcCount ?? 0,
        // No profile for the user and no location from the IP address.
        $process_person_profile: false,
        $geoip_disable: true,
      },
    };
    const response = await send(new URL('/i/v0/e/', host), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([optOut.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
      body: JSON.stringify(event),
    });
    if (!response.ok) throw new Error(`PostHog answered ${String(response.status)}.`);
    return event;
  }

  function registerIpc(desktopIpc, linkedUser) {
    desktopIpc.handle('usage-analytics-preference-get', preference);
    desktopIpc.handle('usage-analytics-preference-set', async ({ enabled }) => {
      const saved = await linkedUser.changeHere('switchRound', () => setEnabled(enabled));
      if (enabled) void reportActive();
      return saved;
    });
  }

  return { registerIpc, preference, setEnabled, reportActive };
}

function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

function isTurnedOffByEnvironment(env) {
  const value = env.DROIDEX_DISABLE_USAGE_ANALYTICS;
  return value === '1' || value === 'true';
}

module.exports = { createUsageAnalytics };
