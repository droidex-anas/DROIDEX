import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  __resetUsageAnalyticsForTest,
  buildRumConfig,
  normalizeBootstrap,
  sanitizeRumEvent,
  setUsageAnalyticsPreference,
  startUsageAnalytics,
} from './usageAnalytics';

const CONTEXT = {
  app_version: '1.3.0',
  platform: 'darwin',
  architecture: 'arm64',
  distribution_channel: 'release',
};

const ENABLED = {
  enabled: true,
  applicationId: 'app-id',
  clientToken: 'pub-client-token',
  site: 'datadoghq.eu',
  version: '1.3.0',
  installationId: '00000000-0000-4000-8000-000000000001',
  firstLaunch: false,
  installOrigin: 'new_install',
  context: CONTEXT,
};

interface RecordedAction {
  name: string;
  context?: Record<string, unknown>;
}

function fakeRum() {
  const actions: RecordedAction[] = [];
  let config: Record<string, unknown> = {};
  let user: { id: string } | null = null;
  let stopped = false;
  let views = 0;
  let inits = 0;
  return {
    api: {
      init: (value: Record<string, unknown>) => {
        inits += 1;
        config = value;
      },
      setUser: (value: { id: string }) => {
        user = value;
      },
      startView: () => {
        views += 1;
      },
      addAction: (name: string, context?: Record<string, unknown>) => {
        actions.push({ name, context });
      },
      stopSession: () => {
        stopped = true;
      },
    },
    stopped: () => stopped,
    views: () => views,
    inits: () => inits,
    actions,
    config: () => config,
    user: () => user,
  };
}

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
    pendingIdleCallbacks: () => idleCallbacks.size,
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

async function flushMicrotasks() {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
}

let schedule: ReturnType<typeof installControlledSchedule>;
let hadWindow = false;
let originalWindow: unknown;

beforeEach(() => {
  hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  originalWindow = Reflect.get(globalThis, 'window');
  schedule = installControlledSchedule();
  __resetUsageAnalyticsForTest();
});

afterEach(() => {
  __resetUsageAnalyticsForTest();
  schedule.restore();
  if (hadWindow) Reflect.set(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

async function startAfterIdle(
  deps: Parameters<typeof startUsageAnalytics>[0],
): Promise<ReturnType<typeof startUsageAnalytics>> {
  const outcome = startUsageAnalytics(deps);
  await flushMicrotasks();
  schedule.runFrame();
  schedule.runIdle();
  return outcome;
}

test('a packaged launch identifies the installation and reports app_opened', async () => {
  const rum = fakeRum();
  const outcome = await startAfterIdle({
    bootstrap: async () => ENABLED,
    loadRum: async () => rum.api,
  });

  assert.equal(outcome, 'started');
  assert.deepEqual(rum.user(), { id: ENABLED.installationId });
  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened'],
  );
  assert.deepEqual(rum.actions[0].context, CONTEXT);
});

test('the Datadog SDK import waits for the post-paint idle turn', async () => {
  const rum = fakeRum();
  let loads = 0;
  const launch = startUsageAnalytics({
    bootstrap: async () => ENABLED,
    loadRum: async () => {
      loads += 1;
      return rum.api;
    },
  });

  await flushMicrotasks();
  assert.equal(loads, 0);
  assert.equal(schedule.pendingFrames(), 1);
  schedule.runFrame();
  assert.equal(loads, 0);
  assert.equal(schedule.pendingIdleCallbacks(), 1);
  schedule.runIdle();

  assert.equal(await launch, 'started');
  assert.equal(loads, 1);
});

test('a disabled build loads no SDK and sends nothing', async () => {
  let loaded = false;
  const outcome = await startUsageAnalytics({
    bootstrap: async () => ({ enabled: false }),
    loadRum: async () => {
      loaded = true;
      throw new Error('should not load');
    },
  });
  assert.equal(outcome, 'disabled');
  assert.equal(loaded, false);
});

test('install_first_launch is reported once and then acknowledged', async () => {
  const rum = fakeRum();
  let acknowledged = 0;
  await startAfterIdle({
    bootstrap: async () => ({ ...ENABLED, firstLaunch: true }),
    reportFirstLaunch: async () => {
      acknowledged += 1;
      return { recorded: true };
    },
    loadRum: async () => rum.api,
  });

  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened', 'install_first_launch'],
  );
  assert.equal(acknowledged, 1);
  assert.equal(rum.actions[1].context?.install_origin, 'new_install');

  // A relaunch of the same installation no longer sets firstLaunch.
  __resetUsageAnalyticsForTest();
  const relaunch = fakeRum();
  await startAfterIdle({
    bootstrap: async () => ENABLED,
    reportFirstLaunch: async () => {
      acknowledged += 1;
      return { recorded: true };
    },
    loadRum: async () => relaunch.api,
  });
  assert.deepEqual(
    relaunch.actions.map((action) => action.name),
    ['app_opened'],
  );
  assert.equal(acknowledged, 1);
});

test('no personal or user-generated data reaches an event payload', async () => {
  const rum = fakeRum();
  await startAfterIdle({
    bootstrap: async () => ({ ...ENABLED, firstLaunch: true }),
    reportFirstLaunch: async () => ({ recorded: true }),
    loadRum: async () => rum.api,
  });

  const allowed = new Set([
    'app_version',
    'platform',
    'architecture',
    'distribution_channel',
    'install_origin',
  ]);
  for (const action of rum.actions) {
    for (const key of Object.keys(action.context ?? {})) {
      assert.equal(allowed.has(key), true, `unexpected property ${key}`);
    }
  }

  const serialized = JSON.stringify({
    config: rum.config(),
    actions: rum.actions,
    user: rum.user(),
  });
  for (const forbidden of ['@', 'Users/', '/home/', 'prompt', 'repository', '.git']) {
    assert.equal(serialized.includes(forbidden), false, `payload leaked ${forbidden}`);
  }
});

test('the SDK is configured for full sampling, no replay, and masked input', async () => {
  const config = buildRumConfig(normalizeBootstrap(ENABLED)!);
  assert.equal(config.service, 'droidex');
  assert.equal(config.env, 'production');
  assert.equal(config.version, '1.3.0');
  assert.equal(config.sessionSampleRate, 100);
  assert.equal(config.sessionReplaySampleRate, 0);
  assert.equal(config.defaultPrivacyLevel, 'mask');
  assert.equal(config.trackUserInteractions, false);
  assert.equal(config.trackResources, false);
  assert.equal(config.trackLongTasks, false);
  assert.equal(config.trackViewsManually, true);
  // file:// renderers have no cookies; without this the SDK cannot keep a session.
  assert.equal(config.sessionPersistence, 'local-storage');
  // usr.id is the installation id and the only identifier we want.
  assert.equal(config.trackAnonymousUser, false);
});

test('local file URLs never leave the app', () => {
  const event: Record<string, unknown> = {
    type: 'view',
    view: {
      url: 'file:///Users/someone/Projects/secret-repo/index.html',
      referrer: 'file:///Users/someone/Projects/secret-repo/',
      name: '/Users/someone/Projects/secret-repo',
    },
    context: { app_version: '1.3.0', cwd: '/Users/someone/Projects/secret-repo' },
  };
  assert.equal(sanitizeRumEvent(event), true);
  assert.deepEqual(event.view, {
    url: 'app://droidex',
    referrer: 'app://droidex',
    name: 'app',
  });
  // The event's own attributes survive; anything not on the allowlist does not.
  assert.deepEqual(event.context, { app_version: '1.3.0' });

  // Event types DROIDEX does not report are discarded outright.
  assert.equal(sanitizeRumEvent({ type: 'resource', resource: { url: 'file:///x' } }), false);
  assert.equal(sanitizeRumEvent(null), false);
});

test('an incomplete bootstrap payload is treated as disabled', () => {
  assert.equal(normalizeBootstrap(null), null);
  assert.equal(normalizeBootstrap({ enabled: false }), null);
  assert.equal(normalizeBootstrap({ ...ENABLED, clientToken: '' }), null);
  assert.equal(normalizeBootstrap({ ...ENABLED, installationId: '' }), null);
  assert.equal(normalizeBootstrap({ ...ENABLED, context: undefined }), null);
});

test('a failing SDK load never propagates', async () => {
  const outcome = await startAfterIdle({
    bootstrap: async () => ENABLED,
    loadRum: async () => {
      throw new Error('network is unavailable');
    },
  });
  assert.equal(outcome, 'failed');
});

test('opting out stops a running client immediately', async () => {
  const rum = fakeRum();
  await startAfterIdle({ bootstrap: async () => ENABLED, loadRum: async () => rum.api });
  Reflect.set(globalThis, 'window', {
    droidex: { setUsageAnalytics: async () => ({ enabled: false }) },
  });
  await setUsageAnalyticsPreference(false);
  assert.equal(rum.stopped(), true);
  assert.equal(sanitizeRumEvent({ type: 'action', context: {} }), false);
});

test('opting out before the idle turn cancels the SDK load', async () => {
  const rum = fakeRum();
  let loads = 0;
  Reflect.set(globalThis, 'window', {
    droidex: { setUsageAnalytics: async () => ({ enabled: false }) },
  });
  const deps = {
    bootstrap: async () => ENABLED,
    loadRum: async () => {
      loads += 1;
      return rum.api;
    },
  };
  const launch = startUsageAnalytics(deps);
  await flushMicrotasks();
  assert.equal(schedule.pendingFrames(), 1);

  await setUsageAnalyticsPreference(false, deps);
  assert.equal(schedule.cancellations.length, 1);
  assert.equal(schedule.pendingFrames(), 0);
  assert.equal(await launch, 'disabled');
  assert.equal(loads, 0);
  assert.equal(rum.views(), 0);
});

test('opting back in after a canceled start initializes cleanly', async () => {
  const rum = fakeRum();
  let loads = 0;
  Reflect.set(globalThis, 'window', {
    droidex: {
      setUsageAnalytics: async (enabled: boolean) => ({ enabled }),
    },
  });
  const deps = {
    bootstrap: async () => ENABLED,
    loadRum: async () => {
      loads += 1;
      return rum.api;
    },
  };
  const firstLaunch = startUsageAnalytics(deps);
  await flushMicrotasks();
  await setUsageAnalyticsPreference(false, deps);
  assert.equal(await firstLaunch, 'disabled');
  assert.equal(loads, 0);

  await setUsageAnalyticsPreference(true, deps);
  const restarted = startUsageAnalytics(deps);
  await flushMicrotasks();
  assert.equal(schedule.pendingFrames(), 1);
  schedule.runFrame();
  schedule.runIdle();

  assert.equal(await restarted, 'started');
  assert.equal(loads, 1);
  assert.equal(rum.inits(), 1);
  assert.equal(rum.views(), 1);
  assert.deepEqual(rum.user(), { id: ENABLED.installationId });
});

test('toggling analytics off and back on does not count the same app open twice', async () => {
  const rum = fakeRum();
  Reflect.set(globalThis, 'window', {
    droidex: {
      setUsageAnalytics: async (enabled: boolean) => ({ enabled }),
    },
  });
  const deps = {
    bootstrap: async () => ({ ...ENABLED, firstLaunch: true }),
    reportFirstLaunch: async () => ({ recorded: true }),
    loadRum: async () => rum.api,
  };
  await startAfterIdle(deps);
  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened', 'install_first_launch'],
  );

  await setUsageAnalyticsPreference(false, deps);
  await setUsageAnalyticsPreference(true, deps);
  const restarted = startUsageAnalytics(deps);
  await flushMicrotasks();
  assert.equal(schedule.pendingFrames(), 1);
  schedule.runFrame();
  schedule.runIdle();

  assert.equal(await restarted, 'started');
  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened', 'install_first_launch'],
  );
  assert.equal(rum.inits(), 1);
});

test('opting out while the SDK is loading never starts a view', async () => {
  const rum = fakeRum();
  let finishLoading = (): void => undefined;
  const loading = new Promise<void>((resolve) => {
    finishLoading = resolve;
  });
  let markLoadingStarted = (): void => undefined;
  const loadingStarted = new Promise<void>((resolve) => {
    markLoadingStarted = resolve;
  });
  // The round trip that stores the preference is slower than the SDK load, so
  // the opt-out has to count from the click, not from the bridge's answer.
  let answerOptOut = (): void => undefined;
  Reflect.set(globalThis, 'window', {
    droidex: {
      setUsageAnalytics: () =>
        new Promise((resolve) => {
          answerOptOut = () => resolve({ enabled: false });
        }),
    },
  });
  const launch = startUsageAnalytics({
    bootstrap: async () => ENABLED,
    loadRum: async () => {
      markLoadingStarted();
      await loading;
      return rum.api;
    },
  });
  await flushMicrotasks();
  schedule.runFrame();
  schedule.runIdle();
  await loadingStarted;

  const optOut = setUsageAnalyticsPreference(false);
  finishLoading();
  assert.equal(await launch, 'disabled');
  answerOptOut();
  await optOut;

  // A view event cannot be discarded by beforeSend, so none may be created.
  assert.equal(rum.views(), 0);
  assert.deepEqual(rum.config(), {});
  assert.deepEqual(rum.actions, []);
});

test('a failed first-launch acknowledgement retries without duplicating the event', async () => {
  const rum = fakeRum();
  let acknowledgements = 0;
  const deps = {
    bootstrap: async () => ({ ...ENABLED, firstLaunch: true }),
    reportFirstLaunch: async () => {
      acknowledgements += 1;
      if (acknowledgements === 1) throw new Error('bridge write failed');
      return { recorded: true };
    },
    loadRum: async () => rum.api,
  };

  assert.equal(await startAfterIdle(deps), 'failed');
  assert.equal(await startAfterIdle(deps), 'started');
  assert.equal(acknowledgements, 2);
  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened', 'install_first_launch'],
  );
});

test('opting back in with a new installation reports its first launch', async () => {
  const rum = fakeRum();
  let installationId = ENABLED.installationId;
  let acknowledgements = 0;
  Reflect.set(globalThis, 'window', {
    droidex: { setUsageAnalytics: async (enabled: boolean) => ({ enabled }) },
  });
  const deps = {
    bootstrap: async () => ({ ...ENABLED, installationId, firstLaunch: true }),
    reportFirstLaunch: async () => {
      acknowledgements += 1;
      return { recorded: true };
    },
    loadRum: async () => rum.api,
  };

  assert.equal(await startAfterIdle(deps), 'started');
  await setUsageAnalyticsPreference(false, deps);
  installationId = '00000000-0000-4000-8000-000000000002';
  await setUsageAnalyticsPreference(true, deps);
  const restarted = startUsageAnalytics(deps);
  await flushMicrotasks();
  schedule.runFrame();
  schedule.runIdle();
  assert.equal(await restarted, 'started');

  assert.equal(acknowledgements, 2);
  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened', 'install_first_launch', 'install_first_launch'],
  );
  assert.deepEqual(rum.user(), { id: installationId });
});

test('a stale first-launch startup cannot overwrite the current consent generation', async () => {
  const rum = fakeRum();
  let finishFirstAck = (): void => undefined;
  const firstAck = new Promise<void>((resolve) => {
    finishFirstAck = resolve;
  });
  Reflect.set(globalThis, 'window', {
    droidex: { setUsageAnalytics: async (enabled: boolean) => ({ enabled }) },
  });
  const firstDeps = {
    bootstrap: async () => ({ ...ENABLED, firstLaunch: true }),
    reportFirstLaunch: () => firstAck,
    loadRum: async () => rum.api,
  };
  const secondDeps = {
    bootstrap: async () => ENABLED,
    loadRum: async () => rum.api,
  };

  const first = startUsageAnalytics(firstDeps);
  await flushMicrotasks();
  schedule.runFrame();
  schedule.runIdle();
  await flushMicrotasks();
  await setUsageAnalyticsPreference(false, firstDeps);
  await setUsageAnalyticsPreference(true, secondDeps);
  const second = startUsageAnalytics(secondDeps);
  await flushMicrotasks();
  schedule.runFrame();
  schedule.runIdle();
  assert.equal(await second, 'started');

  finishFirstAck();
  assert.equal(await first, 'disabled');
  assert.equal(await startUsageAnalytics(secondDeps), 'disabled');
  assert.equal(rum.views(), 2);
});

test('an unrecorded first-launch acknowledgement retries without duplicating the event', async () => {
  const rum = fakeRum();
  let acknowledgements = 0;
  const deps = {
    bootstrap: async () => ({ ...ENABLED, firstLaunch: true }),
    reportFirstLaunch: async () => {
      acknowledgements += 1;
      return { recorded: acknowledgements !== 1 };
    },
    loadRum: async () => rum.api,
  };

  assert.equal(await startAfterIdle(deps), 'failed');
  assert.equal(await startAfterIdle(deps), 'started');
  assert.equal(acknowledgements, 2);
  assert.deepEqual(
    rum.actions.map((action) => action.name),
    ['app_opened', 'install_first_launch'],
  );
});
