const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadBooleanPreference, saveBooleanPreference } = require('./preferenceFile.cjs');

// Sentry's envelope item types, by the name Settings knows them under.
const SENT_KINDS = { session: 'appSession', event: 'crash' };
const FEEDBACK_CATEGORIES = new Set(['bug', 'bad_result', 'good_result', 'safety', 'other']);

function createDiagnostics(options) {
  const dsn = options.dsn || '';
  let sentry = options.sentry ?? null;
  let initializationPromise = null;
  let initializationPromiseGeneration = -1;
  let consentGeneration = 0;
  let isInitialized = false;

  // The Electron Sentry SDK is a large cold require and is only useful in
  // builds with a DSN whose owner has automatic diagnostics enabled.
  function sentryClient() {
    if (!sentry) sentry = options.loadSentry();
    return sentry;
  }

  function initialize() {
    if (!dsn) return Promise.resolve(false);
    if (isInitialized) return Promise.resolve(true);
    if (!initializationPromise || initializationPromiseGeneration !== consentGeneration) {
      initializationPromiseGeneration = consentGeneration;
      const pending = initializeSentry(initializationPromiseGeneration).finally(() => {
        if (initializationPromise === pending) initializationPromise = null;
      });
      initializationPromise = pending;
    }
    return initializationPromise;
  }

  async function initializeSentry(generation) {
    try {
      if (!(await automaticDiagnosticsPreference()).enabled) return false;
      if (generation !== consentGeneration) return false;
      // Saved before Sentry starts: without an ID that lasts, nothing is sent.
      await options.identity.current();
      if (generation !== consentGeneration) return false;
      sentryClient().init({
        dsn,
        release: `droidex@${options.app.getVersion()}`,
        environment: options.app.isPackaged ? 'production' : 'development',
        transport: identifiedTransport,
        sendDefaultPii: false,
        maxBreadcrumbs: 50,
        tracesSampleRate: 0,
        beforeBreadcrumb: filterBreadcrumb,
        beforeSend: scrubEvent,
      });
      isInitialized = true;
    } catch (error) {
      options.logError?.('Sentry initialization skipped', error);
      return false;
    }
    return true;
  }

  // Every envelope Sentry sends, a session or a crash kept from an earlier run
  // included, gets its IDs here on the way out. Sentry never holds them itself,
  // so an ID that was deleted or replaced cannot leave later.
  function identifiedTransport(transportOptions) {
    const { makeElectronOfflineTransport, makeElectronTransport } = sentryClient();
    return makeElectronOfflineTransport((baseOptions) => {
      const transport = makeElectronTransport(baseOptions);
      return {
        ...transport,
        send: async (envelope) => {
          // Sentry keeps it on disk and tries again once diagnostics are on.
          if (!(await automaticDiagnosticsPreference()).enabled)
            throw new Error('Automatic diagnostics are off.');
          const { installationId: userId, pcId, createdAt } = await options.identity.current();
          if (isSessionFromBefore(envelope, createdAt)) return {};
          identifyEnvelope(envelope, userId, pcId);
          const response = await transport.send(envelope);
          if (response.statusCode < 400) {
            const [[{ type }]] = envelope[1];
            if (SENT_KINDS[type])
              await options.identity.recordSent(SENT_KINDS[type], userId, sentContent(envelope));
          }
          return response;
        },
      };
    })(transportOptions);
  }

  function automaticDiagnosticsPreference() {
    return loadBooleanPreference({
      filePath: preferenceFilePath(),
      fs: options.fs || fs,
      fallback: true,
      invalidMessage: 'Diagnostics preference is invalid. Toggle it again in Settings.',
    });
  }

  async function setAutomaticDiagnosticsEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Diagnostics preference must be boolean.');
    const fileSystem = options.fs || fs;
    await saveBooleanPreference({
      filePath: preferenceFilePath(),
      enabled,
      fs: fileSystem,
    });
    consentGeneration += 1;
    if (enabled) {
      await initialize();
      return { enabled: true };
    }

    const disableGeneration = consentGeneration;
    const initializedClient = isInitialized ? sentryClient() : null;
    isInitialized = false;
    if (initializedClient && typeof initializedClient.close === 'function') {
      try {
        await initializedClient.close(2_000);
      } catch (error) {
        options.logError?.('Sentry shutdown failed', error);
      }
    }
    // Counting may still use the IDs, and a re-enable inside the close window
    // owns them now.
    if (!(await options.isCounting()) && disableGeneration === consentGeneration)
      await options.identity.forget();
    return { enabled: false };
  }

  async function reportFeedback(report, context = {}) {
    const normalized = normalizeFeedbackReport(report);
    if (!dsn) throw new Error('Feedback reporting is not configured for this build.');
    const { userId, pcId } = await manualFeedbackIdentity();
    const reportId = createReportId(options.now?.() ?? new Date(), options.randomBytes);
    const technicalDiagnostics = createTechnicalDiagnostics(options);
    const eventId = createEventId(options.eventRandomBytes);
    const attachmentData = normalizeAttachmentData(report.attachmentData);
    const screenshotPng = context.screenshotPng || null;
    const event = {
      event_id: eventId,
      timestamp: (options.now?.() ?? new Date()).toISOString(),
      message: normalized.description,
      exception: manualFeedbackException(normalized.description),
      level: 'error',
      platform: 'javascript',
      release: `droidex@${options.app.getVersion()}`,
      environment: options.app.isPackaged ? 'production' : 'development',
      tags: {
        report_kind: 'manual_feedback',
        report_id: reportId,
        feedback_category: normalized.category,
        ...(pcId && { pc_id: pcId }),
        ...technicalDiagnostics,
      },
      user: { id: userId },
      extra: buildExtra(attachmentData),
      contexts: buildContexts(attachmentData),
    };
    const envelope = await deliverFeedbackEvent(event, {
      dsn,
      fetch: options.fetch,
      timeoutMs: options.deliveryTimeoutMs,
      screenshotPng,
    });
    await options.identity.recordSent('feedback', userId, sentContent(envelope));
    return { reportId, userId, eventId };
  }

  function captureException(error, tags = {}) {
    if (!dsn) return undefined;
    if (!isInitialized) {
      const generation = consentGeneration;
      void initialize().then((ready) => {
        if (ready && generation === consentGeneration) captureException(error, tags);
      });
      return undefined;
    }
    return sentryClient().withScope((scope) => {
      scope.setTags(tags);
      return sentryClient().captureException(error);
    });
  }

  async function manualFeedbackIdentity() {
    try {
      if ((await automaticDiagnosticsPreference()).enabled) {
        const { installationId: userId, pcId } = await options.identity.current();
        return { userId, pcId };
      }
    } catch (error) {
      options.logError?.('The stored ID could not be used; using one made for this report', error);
    }
    return { userId: crypto.randomUUID() };
  }

  function preferenceFilePath() {
    return path.join(options.app.getPath('userData'), 'diagnostics-preferences.json');
  }

  return {
    initialize,
    reportFeedback,
    captureException,
    automaticDiagnosticsPreference,
    setAutomaticDiagnosticsEnabled,
  };
}

// A session from before this user ID may have gone out under the last one. Its
// `sid` would connect the two, also when a later run reports it as crashed.
function isSessionFromBefore(envelope, createdAt) {
  const [[{ type }, payload]] = envelope[1];
  return type === 'session' && payload.started < createdAt;
}

function identifyEnvelope(envelope, userId, pcId) {
  // Sentry keeps one trace ID and start time for a whole run, and one boot time
  // across runs, so each would connect two user IDs.
  delete envelope[0].trace;
  for (const [{ type }, payload] of envelope[1]) {
    if (type === 'session') payload.did = userId;
    if (type === 'event') {
      payload.user = { id: userId };
      payload.tags = { ...payload.tags, pc_id: pcId };
      delete payload.contexts?.trace;
      delete payload.contexts?.app?.app_start_time;
      delete payload.contexts?.device?.boot_time;
    }
  }
}

// An envelope's items as Settings shows them, with a picture or crash dump named
// by its header instead of its bytes.
function sentContent(envelope) {
  return envelope[1].map(([header, payload]) => (ArrayBuffer.isView(payload) ? header : payload));
}

function normalizeFeedbackReport(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Feedback report must be an object.');
  }
  if (!FEEDBACK_CATEGORIES.has(value.category)) {
    throw new Error('Feedback category is invalid.');
  }
  if (typeof value.description !== 'string') {
    throw new Error('Feedback description must be text.');
  }
  const description = value.description.trim();
  if (description.length < 5) throw new Error('Describe the report in at least 5 characters.');
  if (description.length > 2_000)
    throw new Error('Feedback description must be 2,000 characters or less.');
  return { category: value.category, description };
}

function createReportId(date, randomBytes = crypto.randomBytes) {
  const day = date.toISOString().slice(0, 10).replaceAll('-', '');
  return `RPT-${day}-${randomBytes(6).toString('hex').toUpperCase()}`;
}

function createEventId(randomBytes = crypto.randomBytes) {
  return randomBytes(16).toString('hex');
}

function createTechnicalDiagnostics(options) {
  const versions = options.versions || process.versions;
  const systemVersion = options.systemVersion?.() || process.getSystemVersion?.() || os.release();
  return {
    app_version: options.app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    os_version: systemVersion,
    electron_version: versions.electron || 'unknown',
    chrome_version: versions.chrome || 'unknown',
    node_version: versions.node || 'unknown',
    packaged: String(Boolean(options.app.isPackaged)),
  };
}

function scrubEvent(event) {
  // Crashpad can inherit dumps from external tools. The SDK may label them
  // with whichever child exited, so require the dump's own process annotation.
  if (event.platform === 'native' && !event.contexts?.electron?.['crashpad.process_type'])
    return null;
  const filteredBreadcrumbs = Array.isArray(event.breadcrumbs)
    ? event.breadcrumbs.filter((b) => filterBreadcrumb(b) !== null)
    : [];
  const sanitized = { ...event, breadcrumbs: filteredBreadcrumbs, request: undefined };
  if (event.user?.id) sanitized.user = { id: event.user.id };
  else delete sanitized.user;
  return sanitized;
}

function manualFeedbackException(description) {
  return {
    values: [
      {
        type: 'UserSubmittedReport',
        value: description,
        mechanism: { type: 'droidex.feedback', handled: true },
      },
    ],
  };
}

function sanitizeAttachmentEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const category = typeof entry.category === 'string' ? entry.category.slice(0, 64) : 'unknown';
  const message = typeof entry.message === 'string' ? entry.message.slice(0, 500) : '';
  const level = ['info', 'warning', 'error'].includes(entry.level) ? entry.level : 'info';
  const timestamp = typeof entry.timestamp === 'number' ? entry.timestamp : Date.now();
  return { category, message, level, timestamp };
}

const ALLOWED_BREADCRUMB_CATEGORIES = new Set(['app', 'session', 'bridge', 'navigation']);
const ALLOWED_APP_STATE_KEYS = new Set([
  'interactionMode',
  'autonomy',
  'activeSessionCount',
  'view',
]);

function filterBreadcrumb(breadcrumb) {
  if (!breadcrumb?.category) return null;
  if (ALLOWED_BREADCRUMB_CATEGORIES.has(breadcrumb.category)) return breadcrumb;
  return null;
}

function normalizeAttachmentData(data) {
  if (!data || typeof data !== 'object') return {};
  const result = {};
  if (Array.isArray(data.sessionLog)) {
    result.sessionLog = data.sessionLog
      .filter((entry) => entry && typeof entry === 'object')
      .map(sanitizeAttachmentEntry)
      .slice(-50);
  }
  if (data.appState && typeof data.appState === 'object') {
    const filtered = {};
    for (const [key, value] of Object.entries(data.appState)) {
      if (ALLOWED_APP_STATE_KEYS.has(key)) filtered[key] = value;
    }
    result.appState = filtered;
  }
  return result;
}

function buildExtra(attachmentData) {
  if (!attachmentData.sessionLog) return undefined;
  return { session_log: attachmentData.sessionLog };
}

function buildContexts(attachmentData) {
  if (!attachmentData.appState) return undefined;
  return { app_state: attachmentData.appState };
}

async function deliverFeedbackEvent(event, options) {
  const {
    createEventEnvelope,
    dsnFromString,
    getEnvelopeEndpointWithUrlEncodedAuth,
    serializeEnvelope,
  } = require('@sentry/core');
  const dsn = dsnFromString(options.dsn);
  if (!dsn) throw new Error('Feedback reporting configuration is invalid.');
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Feedback delivery is unavailable in this runtime.');
  }

  const envelope = createEventEnvelope({ ...event }, dsn);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 5_000);
  let response;
  try {
    if (options.screenshotPng && options.screenshotPng.length > 0) {
      envelope[1].push([
        {
          type: 'attachment',
          length: options.screenshotPng.length,
          filename: 'screenshot.png',
          content_type: 'image/png',
          attachment_type: 'event.attachment',
        },
        options.screenshotPng,
      ]);
    }
    response = await fetchImpl(getEnvelopeEndpointWithUrlEncodedAuth(dsn), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-sentry-envelope' },
      body: serializeEnvelope(envelope),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);
    if (controller.signal.aborted) {
      throw new Error('Feedback delivery timed out. Check your connection and try again.');
    }
    throw new Error('Feedback delivery failed. Check your connection and try again.', {
      cause: error,
    });
  }

  if (!response.ok) {
    clearTimeout(timeout);
    throw new Error(
      `Feedback delivery was rejected by Sentry (${String(response.status)}). Try again.`,
    );
  }

  let acknowledgment;
  try {
    acknowledgment = await Promise.race([
      response.json(),
      new Promise((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new Error('Feedback delivery timed out.')),
          { once: true },
        );
      }),
    ]);
  } catch {
    clearTimeout(timeout);
    if (controller.signal.aborted) {
      throw new Error('Feedback delivery timed out. Check your connection and try again.');
    }
    throw new Error('Sentry did not acknowledge this report. Try again.');
  }
  clearTimeout(timeout);
  const acknowledgedEventId = acknowledgment?.id;
  if (
    typeof acknowledgedEventId !== 'string' ||
    !/^[a-f0-9]{32}$/.test(acknowledgedEventId) ||
    acknowledgedEventId !== event.event_id
  ) {
    throw new Error('Sentry did not acknowledge this report. Try again.');
  }
  return envelope;
}

module.exports = {
  createDiagnostics,
  normalizeAttachmentData,
  scrubEvent,
};
