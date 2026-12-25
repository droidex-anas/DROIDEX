const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const {
  loadBooleanPreference,
  saveBooleanPreference,
  writeJsonFile,
} = require('./preferenceFile.cjs');

// Anonymous usage counting: one `app_active` event per installation on each day
// it is used, sent to PostHog. Daily, weekly and monthly users, new
// installations and versions in use are all read from that one event.
//
// The only identifier is a random UUID kept in userData. It is never derived
// from hardware, account, username or network identity.

const INSTALLATION_FILENAME = 'usage-analytics.json';
const PREFERENCE_FILENAME = 'usage-analytics-preferences.json';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEND_TIMEOUT_MS = 10_000;

// Files an earlier run leaves in userData. Seeing one means someone who already
// used DROIDEX updated into a build that counts, not a new installation.
const EXISTING_INSTALL_MARKERS = ['diagnostics.json', 'onboarding.json', 'chats'];

function createUsageAnalytics({
  app,
  projectKey,
  host,
  logError,
  fs: fileSystem = fs,
  exists = existsSync,
  fetch: send = fetch,
  env = process.env,
  now = () => new Date(),
}) {
  const userDataFile = (name) => path.join(app.getPath('userData'), name);
  const isConfigured = Boolean(projectKey && host) && !isTurnedOffByEnvironment(env);
  let hadEarlierRun = false;
  let reportedDay = null;
  let optOut = new AbortController();
  // Reports and preference changes touch the same files, so they take turns.
  let work = Promise.resolve();

  function inTurn(task) {
    const done = work.then(task);
    work = done.catch(() => undefined);
    return done;
  }

  /** Call before this run writes anything to userData. */
  function notePriorInstall() {
    hadEarlierRun = EXISTING_INSTALL_MARKERS.some((marker) => exists(userDataFile(marker)));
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
      // Someone who turns counting off and on again is not a new installation.
      hadEarlierRun = true;
      await fileSystem.unlink(userDataFile(INSTALLATION_FILENAME)).catch((error) => {
        if (error?.code !== 'ENOENT') throw error;
      });
    });
    if (enabled) void reportActive();
    return { enabled };
  }

  /**
   * Counts this installation as used today. Runs whenever a window gets focus,
   * so an app left open for a week counts on the days someone returns to it. A
   * report that fails is tried again at the next focus. Never rejects.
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
    const installation = await loadInstallation();
    if (installation.lastActiveDay !== day) {
      await post(installation);
      const sent = {
        ...installation,
        firstLaunchReportedAt: installation.firstLaunchReportedAt ?? now().toISOString(),
        lastActiveDay: day,
      };
      await writeJsonFile(fileSystem, userDataFile(INSTALLATION_FILENAME), sent);
    }
    reportedDay = day;
  }

  async function loadInstallation() {
    const filePath = userDataFile(INSTALLATION_FILENAME);
    try {
      const stored = JSON.parse(await fileSystem.readFile(filePath, 'utf8'));
      if (stored?.version === 1 && UUID_PATTERN.test(stored.installationId)) return stored;
    } catch {
      // A missing or malformed record is replaced below.
    }
    const created = {
      version: 1,
      installationId: crypto.randomUUID(),
      origin: hadEarlierRun ? 'existing_install' : 'new_install',
      createdAt: now().toISOString(),
    };
    // Saved before the first report, so a retry counts the same installation.
    await writeJsonFile(fileSystem, filePath, created);
    return created;
  }

  async function post(installation) {
    const response = await send(new URL('/i/v0/e/', host), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([optOut.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
      body: JSON.stringify({
        api_key: projectKey,
        event: 'app_active',
        distinct_id: installation.installationId,
        properties: {
          app_version: app.getVersion(),
          platform: process.platform,
          architecture: process.arch,
          new_install: installation.origin === 'new_install' && !installation.firstLaunchReportedAt,
          // No profile for the installation and no location from its IP address.
          $process_person_profile: false,
          $geoip_disable: true,
        },
      }),
    });
    if (!response.ok) throw new Error(`PostHog answered ${String(response.status)}.`);
  }

  function registerIpc(desktopIpc) {
    desktopIpc.handle('usage-analytics-preference-get', preference);
    desktopIpc.handle('usage-analytics-preference-set', ({ enabled }) => setEnabled(enabled));
  }

  return { registerIpc, notePriorInstall, preference, setEnabled, reportActive };
}

function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
}

function isTurnedOffByEnvironment(env) {
  const value = env.DROIDEX_DISABLE_USAGE_ANALYTICS;
  return value === '1' || value === 'true';
}

module.exports = { createUsageAnalytics };
