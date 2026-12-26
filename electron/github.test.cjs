const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const {
  authenticate,
  cancelSetup,
  install,
  isGithubDeviceUrl,
  mergePr,
  normalizePr,
  prSelector,
} = require('./github.cjs');
const { runSetupFile } = require('./githubSetup.cjs');

const ghResult = (overrides = {}) => ({
  code: 0,
  stdout: '',
  stderr: '',
  spawnFailed: false,
  ...overrides,
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    if (child.killed) return true;
    child.killed = true;
    queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
    return true;
  };
  return child;
}

// A child that ignores SIGTERM and closes only on SIGKILL.
function stubbornChild() {
  const child = fakeChild();
  child.signals = [];
  child.kill = (signal) => {
    child.signals.push(signal ?? 'SIGTERM');
    if (signal === 'SIGKILL') queueMicrotask(() => child.emit('close', null, 'SIGKILL'));
    return true;
  };
  return child;
}

// A step that the test finishes by hand once it has started.
function heldStep() {
  let markStarted;
  let finish;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const run = () => {
    markStarted();
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  return { started, run, finish: (value) => finish(value) };
}

// Timers the test fires by hand: timers[0] is the deadline, timers[1] the SIGKILL grace.
function manualTimers() {
  const timers = [];
  return {
    timers,
    setTimer: (callback, timeoutMs) => {
      const timer = { callback, timeoutMs, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimer: () => undefined,
  };
}

test('cancelling during Homebrew discovery never starts installation', async () => {
  const discovery = heldStep();
  let installationStarted = false;
  const pending = install({
    resolveBrew: discovery.run,
    execute: async () => {
      installationStarted = true;
      return { code: 0, timedOut: false };
    },
  });
  await discovery.started;

  cancelSetup();
  discovery.finish('/opt/homebrew/bin/brew');

  assert.deepEqual(await pending, {
    ok: false,
    reason: 'cancelled',
    message: 'GitHub CLI installation was cancelled.',
  });
  assert.equal(installationStarted, false);
});

test('cancelling installation escalates when Homebrew ignores SIGTERM', async () => {
  const child = stubbornChild();
  const { timers, ...timerOptions } = manualTimers();
  const pending = install({
    resolveBrew: async () => '/opt/homebrew/bin/brew',
    execute: (file, args, options) =>
      runSetupFile(file, args, {
        ...options,
        terminationGraceMs: 25,
        spawnProcess: () => child,
        ...timerOptions,
      }),
    resolveGh: async () => '/opt/homebrew/bin/gh',
  });
  await Promise.resolve();

  cancelSetup();
  assert.deepEqual(child.signals, ['SIGTERM']);
  assert.equal(timers[1].timeoutMs, 25);
  timers[1].callback();

  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(await pending, {
    ok: false,
    reason: 'cancelled',
    message: 'GitHub CLI installation was cancelled.',
  });
});

test('only one GitHub setup operation runs at a time', async () => {
  const installation = heldStep();
  const first = install({
    resolveBrew: async () => '/opt/homebrew/bin/brew',
    execute: installation.run,
    resolveGh: async () => '/opt/homebrew/bin/gh',
  });
  await installation.started;

  const second = await install({ resolveBrew: async () => '/opt/homebrew/bin/brew' });
  assert.deepEqual(second, {
    ok: false,
    reason: 'busy',
    message: 'GitHub setup is already running.',
  });

  installation.finish({ code: 0, timedOut: false });
  assert.deepEqual(await first, { ok: true });
});

test('accepts only the exact GitHub device-login URL', () => {
  assert.equal(isGithubDeviceUrl('https://github.com/login/device'), true);
  assert.equal(isGithubDeviceUrl('https://github.com/login/device/extra'), false);
  assert.equal(isGithubDeviceUrl('https://github.com.evil.test/login/device'), false);
  assert.equal(isGithubDeviceUrl('http://github.com/login/device'), false);
  assert.equal(isGithubDeviceUrl('not a URL'), false);
});

test('browser URL rejection stays owned until bounded termination closes the child', async () => {
  const child = stubbornChild();
  const { timers, ...timerOptions } = manualTimers();
  let settled = false;
  const pending = authenticate({
    resolveGh: async () => '/opt/homebrew/bin/gh',
    spawnProcess: () => child,
    verifyAuth: async () => true,
    authTimeoutMs: 1_000,
    terminationGraceMs: 25,
    ...timerOptions,
  }).then((result) => {
    settled = true;
    return result;
  });
  await Promise.resolve();

  child.stderr.write('Open this URL: https://github.com.evil.test/login/device\n');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(settled, false);
  assert.deepEqual(child.signals, ['SIGTERM']);
  assert.equal(timers[1].timeoutMs, 25);
  timers[1].callback();

  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(await pending, {
    ok: false,
    reason: 'browser_failed',
    message: 'GitHub CLI did not provide a trusted sign-in page.',
  });
});

test('a timed-out or cancelled browser authentication escalates when its child ignores SIGTERM', async () => {
  const outcomes = [
    ['timeout', (timers) => timers[0].callback(), 'GitHub sign-in timed out.'],
    ['cancelled', () => cancelSetup(), 'GitHub sign-in was cancelled.'],
  ];
  for (const [reason, interrupt, message] of outcomes) {
    const child = stubbornChild();
    const { timers, ...timerOptions } = manualTimers();
    const pending = authenticate({
      resolveGh: async () => '/opt/homebrew/bin/gh',
      spawnProcess: () => child,
      verifyAuth: async () => true,
      authTimeoutMs: 100,
      terminationGraceMs: 25,
      ...timerOptions,
    });
    await Promise.resolve();

    assert.equal(timers[0].timeoutMs, 100, reason);
    interrupt(timers);
    await Promise.resolve();
    assert.deepEqual(child.signals, ['SIGTERM'], reason);

    assert.equal(timers[1].timeoutMs, 25, reason);
    timers[1].callback();
    assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL'], reason);
    assert.deepEqual(await pending, { ok: false, reason, message });
  }
});

test('PR selectors accept only bare non-negative digit strings', () => {
  assert.equal(prSelector(78), '78');
  assert.equal(prSelector('078'), '078');
  assert.equal(prSelector(0), '0');
  for (const value of [
    null,
    undefined,
    '',
    '-1',
    '--repo=other/repo',
    '12abc',
    '1.5',
    'feature/foo',
    'https://github.com/example/repo/pull/78',
    ' 12',
    '12 ',
  ]) {
    assert.equal(prSelector(value), null, String(value));
  }
});

test('mergePr requires a known own strategy and a bare PR number before spawning gh', async () => {
  let spawned = false;
  const runGh = async () => {
    spawned = true;
    return ghResult();
  };
  const badSelector = await mergePr('/repo', { prNumber: '--repo=evil', method: 'squash' }, runGh);
  assert.deepEqual(badSelector, { ok: false, reason: 'missing_pr' });
  // Inherited Object.prototype names must not resolve to a merge flag.
  const badMethods = [
    'fast-forward',
    undefined,
    'toString',
    'constructor',
    'hasOwnProperty',
    '__proto__',
  ];
  for (const method of badMethods) {
    assert.deepEqual(
      await mergePr('/repo', { prNumber: 12, method }, runGh),
      { ok: false, reason: 'invalid_method' },
      String(method),
    );
  }
  assert.equal(spawned, false);
});

test('mergePr passes the chosen strategy to gh and reports its refusal', async () => {
  const calls = [];
  const ok = await mergePr('/repo', { prNumber: 12, method: 'squash' }, async (_cwd, args) => {
    calls.push(args);
    return ghResult();
  });
  assert.deepEqual(ok, { ok: true });
  assert.deepEqual(calls[0], ['pr', 'merge', '--squash', '--', '12']);

  const refused = await mergePr('/repo', { prNumber: 12, method: 'rebase' }, async () =>
    ghResult({ code: 1, stderr: 'Pull request is not mergeable\n' }),
  );
  assert.deepEqual(refused, {
    ok: false,
    reason: 'gh_error',
    message: 'Pull request is not mergeable',
  });

  const missingGh = await mergePr('/repo', { prNumber: 12, method: 'merge' }, async () =>
    ghResult({ code: 1, spawnFailed: true }),
  );
  assert.deepEqual(missingGh, { ok: false, reason: 'gh_unavailable' });
});

test('normalizePr keeps a queued re-run pending and never merges two checks into one key', () => {
  const stillQueued = normalizePr({
    number: 1,
    statusCheckRollup: [
      { workflowName: 'CI', name: 'build', status: 'QUEUED' },
      { workflowName: 'CI', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
  });
  assert.equal(stillQueued.checks, 'pending');

  // 'Build/Test' + 'lint' and 'Build' + 'Test/lint' are different checks.
  const bothCounted = normalizePr({
    number: 2,
    statusCheckRollup: [
      // The failure is listed first on purpose: a key that merges the two lets
      // the later success bury it, so this reads 'pass' on a colliding key.
      { workflowName: 'Build', name: 'Test/lint', status: 'COMPLETED', conclusion: 'FAILURE' },
      { workflowName: 'Build/Test', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
    ],
  });
  assert.equal(bothCounted.checks, 'fail');
});
