import type * as Sentry from '@sentry/electron/renderer';

interface AutomaticDiagnosticsPreference {
  enabled: boolean;
}

export interface DiagnosticsBreadcrumb {
  category: string;
  message: string;
  level?: 'info' | 'warning' | 'error';
  timestamp: number;
}

export interface DiagnosticsAppState {
  interactionMode?: string;
  autonomy?: string;
  activeSessionCount?: number;
  view?: string;
}

type SentryRenderer = Pick<
  typeof Sentry,
  'init' | 'addBreadcrumb' | 'setContext' | 'captureException'
>;

interface DiagnosticsBridge {
  getAutomaticDiagnostics?: () => Promise<unknown>;
  setAutomaticDiagnostics?: (enabled: boolean) => Promise<unknown>;
}

const MAX_BREADCRUMBS = 50;
const SESSION_LOG_CAPACITY = 50;
const MAX_STARTUP_ERRORS = 10;
const TELEMETRY_IDLE_TIMEOUT_MS = 1_800;
const STARTUP_ERROR_EVENTS = ['error', 'unhandledrejection'] as const;
const ALLOWED_BREADCRUMB_CATEGORIES = new Set(['app', 'session', 'bridge', 'navigation']);

let sentry: SentryRenderer | null = null;
let initialization: Promise<void> | null = null;
let initializationGeneration = -1;
let consentGeneration = 0;
let reportingAllowed = true;
let cancelScheduledSdkLoad: (() => void) | null = null;
let sentryLoader: () => Promise<SentryRenderer> = loadSentry;
let errorCaptureTarget: Pick<Window, 'addEventListener' | 'removeEventListener'> | null = null;
let currentAppState: DiagnosticsAppState = {};
const sessionLog: DiagnosticsBreadcrumb[] = [];
const startupErrors: unknown[] = [];
const pendingSentryBreadcrumbs: DiagnosticsBreadcrumb[] = [];

interface SchedulerRuntime {
  requestAnimationFrame?: (callback: (time: number) => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
  requestIdleCallback?: (
    callback: (deadline: IdleDeadline) => void,
    options?: { timeout: number },
  ) => number;
  cancelIdleCallback?: (handle: number) => void;
}

/**
 * Runs non-critical telemetry work after the next painted frame. The idle
 * timeout bounds a busy renderer; without both scheduling primitives one
 * cancelable timer provides the same bounded deferral.
 */
export function scheduleTelemetryAfterFirstPaint(callback: () => void): () => void {
  const runtime = globalThis as SchedulerRuntime;
  let cancelled = false;
  const run = () => {
    if (!cancelled) callback();
  };
  const requestFrame = runtime.requestAnimationFrame?.bind(globalThis);
  const requestIdle = runtime.requestIdleCallback?.bind(globalThis);
  if (!requestFrame || !requestIdle) {
    const fallbackTimer = setTimeout(run, TELEMETRY_IDLE_TIMEOUT_MS);
    return () => {
      cancelled = true;
      clearTimeout(fallbackTimer);
    };
  }

  let idleHandle: number | undefined;
  const frameHandle = requestFrame(() => {
    if (cancelled) return;
    idleHandle = requestIdle(
      () => {
        if (!cancelled) callback();
      },
      { timeout: TELEMETRY_IDLE_TIMEOUT_MS },
    );
  });
  return () => {
    cancelled = true;
    runtime.cancelAnimationFrame?.(frameHandle);
    if (idleHandle !== undefined) runtime.cancelIdleCallback?.(idleHandle);
  };
}

export function initializeRendererDiagnostics(): Promise<void> {
  installErrorCapture();
  if (sentry) {
    if (reportingAllowed) sentry.setContext('app', { ...currentAppState });
    return Promise.resolve();
  }
  if (!initialization || initializationGeneration !== consentGeneration) {
    initializationGeneration = consentGeneration;
    const pending = initializeAutomaticDiagnostics(initializationGeneration).finally(() => {
      if (initialization === pending) initialization = null;
    });
    initialization = pending;
  }
  return initialization;
}

async function initializeAutomaticDiagnostics(generation: number): Promise<void> {
  let enabled = false;
  try {
    enabled = (await getAutomaticDiagnostics()).enabled;
  } catch {
    return;
  }
  if (generation !== consentGeneration) return;
  if (!enabled) {
    disableRendererReporting();
    return;
  }
  if (!(await waitForDeferredSdkLoad(generation))) return;

  let loaded: SentryRenderer;
  try {
    loaded = await sentryLoader();
    if (generation !== consentGeneration || !reportingAllowed) return;
    loaded.init({
      sendDefaultPii: false,
      maxBreadcrumbs: MAX_BREADCRUMBS,
      tracesSampleRate: 0,
      // GlobalHandlers already captures uncaught errors and rejections;
      // BrowserApiErrors monkey-patches every rAF/setTimeout/event listener on
      // the hot path, and Breadcrumbs hooks DOM/console/fetch only for
      // filterBreadcrumb to discard them.
      integrations: (defaults) =>
        defaults.filter(
          (integration) =>
            integration.name !== 'BrowserApiErrors' && integration.name !== 'Breadcrumbs',
        ),
      beforeBreadcrumb: filterBreadcrumb,
      beforeSend: (event) => (reportingAllowed ? event : null),
    });
  } catch {
    return;
  }
  sentry = loaded;
  sentry.setContext('app', { ...currentAppState });
  for (const breadcrumb of pendingSentryBreadcrumbs) forwardDiagnosticsBreadcrumb(breadcrumb);
  pendingSentryBreadcrumbs.length = 0;
  for (const error of startupErrors) sentry.captureException(error);
  startupErrors.length = 0;
}

function waitForDeferredSdkLoad(generation: number): Promise<boolean> {
  return new Promise((resolve) => {
    const cancelSchedule = scheduleTelemetryAfterFirstPaint(() => {
      cancelScheduledSdkLoad = null;
      resolve(generation === consentGeneration && reportingAllowed);
    });
    cancelScheduledSdkLoad = () => {
      cancelSchedule();
      cancelScheduledSdkLoad = null;
      resolve(false);
    };
  });
}

function disableRendererReporting(): void {
  reportingAllowed = false;
  cancelScheduledSdkLoad?.();
  startupErrors.length = 0;
  pendingSentryBreadcrumbs.length = 0;
  removeErrorCapture();
}

function installErrorCapture(): void {
  if (errorCaptureTarget) return;
  const target = (
    globalThis as { window?: Pick<Window, 'addEventListener' | 'removeEventListener'> }
  ).window;
  if (!target) return;
  for (const type of STARTUP_ERROR_EVENTS) target.addEventListener(type, captureStartupEvent);
  errorCaptureTarget = target;
}

function removeErrorCapture(): void {
  if (!errorCaptureTarget) return;
  for (const type of STARTUP_ERROR_EVENTS) {
    errorCaptureTarget.removeEventListener(type, captureStartupEvent);
  }
  errorCaptureTarget = null;
}

function captureStartupEvent(event: ErrorEvent | PromiseRejectionEvent): void {
  if (sentry) return;
  const record = event as { reason?: unknown; error?: unknown; message?: unknown };
  const error = 'reason' in record ? record.reason : (record.error ?? record.message);
  if (startupErrors.length === MAX_STARTUP_ERRORS) startupErrors.shift();
  startupErrors.push(error);
}

async function loadSentry(): Promise<SentryRenderer> {
  const { init, addBreadcrumb, setContext, captureException } =
    await import('@sentry/electron/renderer');
  return { init, addBreadcrumb, setContext, captureException };
}

function forwardDiagnosticsBreadcrumb(entry: DiagnosticsBreadcrumb): void {
  sentry?.addBreadcrumb({
    category: entry.category,
    message: entry.message,
    level: entry.level,
    type: 'default',
  });
}

/**
 * Adds an operational breadcrumb visible in crash reports and the manual
 * report session log. Only categories in ALLOWED_BREADCRUMB_CATEGORIES pass
 * the auto-crash filter; user content (prompts, messages, URLs) never does.
 */
export function addDiagnosticsBreadcrumb(
  category: string,
  message: string,
  level: 'info' | 'warning' | 'error' = 'info',
): void {
  if (!ALLOWED_BREADCRUMB_CATEGORIES.has(category)) return;
  const entry: DiagnosticsBreadcrumb = {
    category,
    message,
    level,
    timestamp: Date.now(),
  };
  sessionLog.push(entry);
  if (sessionLog.length > SESSION_LOG_CAPACITY) sessionLog.shift();
  if (!reportingAllowed) return;
  if (sentry) {
    forwardDiagnosticsBreadcrumb(entry);
    return;
  }
  pendingSentryBreadcrumbs.push(entry);
  if (pendingSentryBreadcrumbs.length > MAX_BREADCRUMBS) pendingSentryBreadcrumbs.shift();
}

export function setDiagnosticsContext(state: DiagnosticsAppState): void {
  currentAppState = { ...state };
  if (reportingAllowed) sentry?.setContext('app', { ...currentAppState });
}

export function getSessionLog(): DiagnosticsBreadcrumb[] {
  return sessionLog.map((entry) => ({ ...entry }));
}

export function getCurrentAppState(): DiagnosticsAppState {
  return { ...currentAppState };
}

/** @internal Reset module state for deterministic tests. */
export function __resetDiagnosticsForTest(options?: {
  loadSentry?: () => Promise<SentryRenderer>;
}): void {
  consentGeneration += 1;
  cancelScheduledSdkLoad?.();
  removeErrorCapture();
  sessionLog.length = 0;
  startupErrors.length = 0;
  pendingSentryBreadcrumbs.length = 0;
  currentAppState = {};
  sentry = null;
  initialization = null;
  initializationGeneration = -1;
  reportingAllowed = true;
  sentryLoader = options?.loadSentry ?? loadSentry;
}

export async function getAutomaticDiagnostics(): Promise<AutomaticDiagnosticsPreference> {
  return normalizePreference(
    (await diagnosticsBridge()?.getAutomaticDiagnostics?.()) ?? { enabled: false },
  );
}

export async function setAutomaticDiagnostics(
  enabled: boolean,
): Promise<AutomaticDiagnosticsPreference> {
  const generation = ++consentGeneration;
  cancelScheduledSdkLoad?.();
  if (!enabled) disableRendererReporting();
  const preference = normalizePreference(
    (await diagnosticsBridge()?.setAutomaticDiagnostics?.(enabled)) ?? { enabled: false },
  );
  if (generation !== consentGeneration) return preference;
  if (!preference.enabled) {
    disableRendererReporting();
    return preference;
  }
  reportingAllowed = true;
  installErrorCapture();
  void initializeRendererDiagnostics();
  return preference;
}

function filterBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  if (!reportingAllowed || !breadcrumb.category) return null;
  if (ALLOWED_BREADCRUMB_CATEGORIES.has(breadcrumb.category)) return breadcrumb;
  return null;
}

function diagnosticsBridge(): DiagnosticsBridge | undefined {
  return window.droidex as DiagnosticsBridge | undefined;
}

function normalizePreference(value: unknown): AutomaticDiagnosticsPreference {
  const enabled =
    value && typeof value === 'object' ? (value as { enabled?: unknown }).enabled : undefined;
  if (typeof enabled !== 'boolean') throw new Error('Diagnostics preference response is invalid.');
  return { enabled };
}
