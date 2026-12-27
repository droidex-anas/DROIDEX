import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import {
  addDiagnosticsBreadcrumb,
  getSessionLog,
  initializeRendererDiagnostics,
  setAutomaticDiagnostics,
  __resetDiagnosticsForTest,
} from './rendererDiagnostics';

beforeEach(() => {
  __resetDiagnosticsForTest();
});

afterEach(() => {
  __resetDiagnosticsForTest();
});

function installControlledSchedule() {
  let nextHandle = 1;
  const frames = new Map<number, () => void>();
  const idleCallbacks = new Map<number, (deadline: IdleDeadline) => void>();
  const cancellations: string[] = [];
  const originals = new Map<string, { present: boolean; value: unknown }>();
  const replace = (name: string, value: unknown) => {
    originals.set(name, {
      present: Object.prototype.hasOwnProperty.call(globalThis, name),
      value: Reflect.get(globalThis, name),
    });
    Reflect.set(globalThis, name, value);
  };

  replace('requestAnimationFrame', (callback: () => void) => {
    const handle = nextHandle++;
    frames.set(handle, callback);
    return handle;
  });
  replace('cancelAnimationFrame', (handle: number) => {
    frames.delete(handle);
    cancellations.push(`frame:${handle}`);
  });
  replace('requestIdleCallback', (callback: (deadline: IdleDeadline) => void) => {
    const handle = nextHandle++;
    idleCallbacks.set(handle, callback);
    return handle;
  });
  replace('cancelIdleCallback', (handle: number) => {
    idleCallbacks.delete(handle);
    cancellations.push(`idle:${handle}`);
  });

  return {
    cancellations,
    pendingFrames: () => frames.size,
    runFrame() {
      const first = [...frames.entries()][0];
      assert.ok(first, 'expected a scheduled animation frame');
      frames.delete(first[0]);
      first[1]();
    },
    runIdle() {
      const first = [...idleCallbacks.entries()][0];
      assert.ok(first, 'expected a scheduled idle callback');
      idleCallbacks.delete(first[0]);
      first[1]({ didTimeout: false, timeRemaining: () => 20 });
    },
    restore() {
      for (const [name, original] of originals) {
        if (original.present) Reflect.set(globalThis, name, original.value);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
}

type WindowListener = (event: unknown) => void;

function installDiagnosticsWindow(bridge: Record<string, unknown>) {
  const listeners = new Map<string, Set<WindowListener>>();
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const originalWindow = Reflect.get(globalThis, 'window');
  const target = {
    droidex: bridge,
    addEventListener(type: string, listener: WindowListener) {
      const existing = listeners.get(type) ?? new Set<WindowListener>();
      existing.add(listener);
      listeners.set(type, existing);
    },
    removeEventListener(type: string, listener: WindowListener) {
      listeners.get(type)?.delete(listener);
    },
  };
  Reflect.set(globalThis, 'window', target);
  return {
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    restore() {
      if (hadWindow) Reflect.set(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    },
  };
}

interface FakeSentryConfig {
  beforeSend?: (event: unknown) => unknown;
  beforeBreadcrumb?: (breadcrumb: Record<string, unknown>) => unknown;
  [key: string]: unknown;
}

function fakeSentry() {
  const breadcrumbs: Record<string, unknown>[] = [];
  const exceptions: unknown[] = [];
  let config: FakeSentryConfig = {};
  return {
    api: {
      init: (value: FakeSentryConfig) => {
        config = value;
      },
      addBreadcrumb: (breadcrumb: Record<string, unknown>) => {
        breadcrumbs.push(breadcrumb);
      },
      setContext: () => undefined,
      captureException: (error: unknown) => {
        exceptions.push(error);
        return 'event-id';
      },
    },
    breadcrumbs,
    exceptions,
    config: () => config,
  };
}

async function flushMicrotasks() {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

test('addDiagnosticsBreadcrumb records only allowed categories into the session log', () => {
  addDiagnosticsBreadcrumb('console', 'leaked log');
  addDiagnosticsBreadcrumb('fetch', 'GET /api/secret');
  addDiagnosticsBreadcrumb('ui.click', 'button pressed');
  assert.equal(getSessionLog().length, 0);

  addDiagnosticsBreadcrumb('session', 'mode changed to spec');
  addDiagnosticsBreadcrumb('app', 'app focused');
  addDiagnosticsBreadcrumb('bridge', 'bridge connected');
  addDiagnosticsBreadcrumb('navigation', 'navigated to /settings');

  const log = getSessionLog();
  assert.deepEqual(
    log.map((entry) => entry.category),
    ['session', 'app', 'bridge', 'navigation'],
  );
  assert.equal(log[0].message, 'mode changed to spec');
  for (const entry of log) {
    assert.equal(typeof entry.timestamp, 'number');
  }
});

test('renderer events and breadcrumbs are rejected after diagnostics is disabled', async () => {
  let enabled = true;
  const schedule = installControlledSchedule();
  const win = installDiagnosticsWindow({
    getAutomaticDiagnostics: async () => ({ enabled }),
    setAutomaticDiagnostics: async (next: boolean) => {
      enabled = next;
      return { enabled: next };
    },
  });
  const sentry = fakeSentry();
  try {
    __resetDiagnosticsForTest({ loadSentry: async () => sentry.api });
    const initialization = initializeRendererDiagnostics();
    await flushMicrotasks();
    schedule.runFrame();
    schedule.runIdle();
    await initialization;

    assert.equal(sentry.config().sendDefaultPii, false);
    const { beforeSend, beforeBreadcrumb } = sentry.config();
    if (typeof beforeSend !== 'function' || typeof beforeBreadcrumb !== 'function') {
      throw new Error('Sentry was not initialized with consent gates.');
    }
    const event = { message: 'renderer failure' };
    const breadcrumb = { category: 'session', message: 'session opened' };
    assert.equal(beforeSend(event), event);
    assert.equal(beforeBreadcrumb(breadcrumb), breadcrumb);

    await setAutomaticDiagnostics(false);
    assert.equal(beforeSend(event), null);
    assert.equal(beforeBreadcrumb(breadcrumb), null);
  } finally {
    win.restore();
    schedule.restore();
  }
});

test('disabling before the idle turn cancels the Sentry SDK load and capture listeners', async () => {
  const schedule = installControlledSchedule();
  const win = installDiagnosticsWindow({
    getAutomaticDiagnostics: async () => ({ enabled: true }),
    setAutomaticDiagnostics: async () => ({ enabled: false }),
  });
  const sentry = fakeSentry();
  let loads = 0;
  try {
    __resetDiagnosticsForTest({
      loadSentry: async () => {
        loads += 1;
        return sentry.api;
      },
    });
    const initialization = initializeRendererDiagnostics();
    await flushMicrotasks();
    assert.equal(schedule.pendingFrames(), 1);
    assert.equal(win.listenerCount('error'), 1);

    await setAutomaticDiagnostics(false);
    assert.equal(schedule.cancellations.length, 1);
    assert.equal(schedule.pendingFrames(), 0);
    assert.equal(win.listenerCount('error'), 0);
    await initialization;

    assert.equal(loads, 0);
    assert.equal(sentry.breadcrumbs.length, 0);
  } finally {
    win.restore();
    schedule.restore();
  }
});

test('re-enabling after a canceled start initializes without a stale load race', async () => {
  let enabled = true;
  const schedule = installControlledSchedule();
  const win = installDiagnosticsWindow({
    getAutomaticDiagnostics: async () => ({ enabled }),
    setAutomaticDiagnostics: async (next: boolean) => {
      enabled = next;
      return { enabled: next };
    },
  });
  const sentry = fakeSentry();
  let loads = 0;
  __resetDiagnosticsForTest({
    loadSentry: async () => {
      loads += 1;
      return sentry.api;
    },
  });
  try {
    const firstInitialization = initializeRendererDiagnostics();
    await flushMicrotasks();
    addDiagnosticsBreadcrumb('session', 'before disable');
    await setAutomaticDiagnostics(false);
    await firstInitialization;
    assert.equal(loads, 0);
    assert.deepEqual(
      getSessionLog().map((entry) => entry.message),
      ['before disable'],
    );

    await setAutomaticDiagnostics(true);
    const restarted = initializeRendererDiagnostics();
    await flushMicrotasks();
    assert.equal(schedule.pendingFrames(), 1);
    schedule.runFrame();
    schedule.runIdle();
    await restarted;

    assert.equal(loads, 1);
    assert.equal(sentry.config().tracesSampleRate, 0);
    assert.deepEqual(sentry.breadcrumbs, []);
    assert.deepEqual(sentry.exceptions, []);
  } finally {
    win.restore();
    schedule.restore();
  }
});
