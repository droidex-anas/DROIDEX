import assert from 'node:assert/strict';
import test from 'node:test';

import { UsageLimitError } from '../providers/usageLimit.js';
import { classifyHarnessFailure } from './harnessFailures.js';

const now = Date.parse('2026-05-12T12:00:00Z');
const hour = 3_600_000;

test('cancellation wins even over a typed refusal or process termination', () => {
  assert.equal(
    classifyHarnessFailure({
      harness: 'droid',
      cancelled: true,
      error: new UsageLimitError('429'),
    }),
    null,
  );
  assert.equal(
    classifyHarnessFailure({ harness: 'claude', error: { name: 'AbortError' }, signal: 'SIGTERM' }),
    null,
  );
});

test('cancellation does not read the error', () => {
  assert.equal(
    classifyHarnessFailure({
      harness: 'droid',
      cancelled: true,
      get error(): never {
        throw new Error('error read after cancellation');
      },
    }),
    null,
  );
});

test('throwing error fields do not hide usable evidence', () => {
  const error = new UsageLimitError('HTTP 429: resets in 7 minutes');
  for (const field of ['name', 'code', 'status', 'statusCode', 'limit', 'errorKind']) {
    Object.defineProperty(error, field, {
      get() {
        throw new Error(`cannot read ${field}`);
      },
    });
  }
  const failure = classifyHarnessFailure({ harness: 'droid', error, now });
  assert.equal(failure?.kind, 'usage-limit');
  assert.equal(failure.wakeAt, now + 480_000);

  Object.defineProperty(error, 'message', {
    get() {
      throw new Error('cannot read message');
    },
  });
  assert.equal(
    classifyHarnessFailure({ harness: 'droid', error, message: 'Invalid access token' })?.kind,
    'auth-error',
  );
});

test('a revoked error proxy does not hide a typed turn refusal', () => {
  const { proxy: error, revoke } = Proxy.revocable({}, {});
  revoke();
  const failure = classifyHarnessFailure({
    harness: 'droid',
    error,
    errorKind: 'usage_limit',
    resetsAt: now + 10_000,
    now,
  });
  assert.equal(failure?.kind, 'usage-limit');
  assert.equal(failure.wakeAt, now + 70_000);
});

test('a typed refusal overrides billing text and wakes a minute after the one-hour boundary', () => {
  const error = new UsageLimitError('Payment required', { resetsAt: now + hour });
  const failure = classifyHarnessFailure({ harness: 'codex', error, now });
  assert.ok(failure && failure.wakeAt !== undefined);
  assert.deepEqual(failure, {
    kind: 'usage-limit',
    harness: 'codex',
    summary: 'Codex hit its usage limit',
    detail: 'Payment required',
    resetsAt: now + hour,
    wakeAt: now + hour + 60_000,
  });
});

test('an unreadable typed reset falls back to the message without losing the refusal', () => {
  const error = new UsageLimitError('Payment required; resets in 7 minutes', {
    get resetsAt(): never {
      throw new Error('cannot read reset');
    },
  });
  const failure = classifyHarnessFailure({ harness: 'codex', error, now });
  assert.equal(failure?.kind, 'usage-limit');
  assert.equal(failure.resetsAt, now + 420_000);
  assert.equal(failure.wakeAt, now + 480_000);
});

test('typed turn fields work without the original error', () => {
  const failure = classifyHarnessFailure({
    harness: 'droid',
    errorKind: 'usage_limit',
    message: 'Unauthorized',
    resetsAt: now + 10_000,
    now,
  });
  assert.ok(failure && failure.wakeAt !== undefined);
  assert.equal(failure.wakeAt, now + 70_000);
});

test('a later reset is reported but never scheduled', () => {
  const error = new UsageLimitError('Limit reached', { resetsAt: now + hour + 1 });
  const failure = classifyHarnessFailure({ harness: 'claude', error, now });
  assert.ok(failure && failure.wakeAt === undefined);
  assert.equal(failure.resetsAt, now + hour + 1);
  assert.ok(!('wakeAt' in failure));
});

test('past, current, missing and non-finite resets leave no reset or wake', () => {
  for (const resetsAt of [now - 1, now, undefined, Infinity, NaN]) {
    const error = new UsageLimitError('Limit reached', { resetsAt });
    const failure = classifyHarnessFailure({ harness: 'codex', error, now });
    assert.ok(failure && failure.wakeAt === undefined);
    assert.equal(failure.kind, 'usage-limit');
    assert.ok(!('resetsAt' in failure) && !('wakeAt' in failure));
  }
});

test('billing takes precedence over auth, rate limits and a failed exit', () => {
  for (const message of [
    'HTTP 402',
    'Payment required',
    'Your subscription has expired',
    'Plan expired',
    'Trial ended',
    'Out of credits',
    'Credit balance is too low',
    'Billing quota exceeded',
    'insufficient_quota',
    'You exceeded your current quota, please check your plan and billing details',
    'You exceeded your current quota',
    'Exceeded current quota',
    'Please check your plan and billing details',
    'Please check your billing details',
  ]) {
    const failure = classifyHarnessFailure({
      harness: 'droid',
      message: `HTTP 429 Unauthorized: ${message}`,
      exitCode: 1,
      resetsAt: now + 1000,
      now,
    });
    assert.equal(failure?.kind, 'expired-plan', message);
    assert.equal(failure.summary, "Droid's plan or credits ran out");
    assert.ok(!('resetsAt' in failure) && !('wakeAt' in failure));
  }
});

test('rolling and unspecified 429 quotas schedule a wake rather than expiring the plan', () => {
  for (const quota of [
    'hourly quota',
    'daily quota',
    'minute quota',
    'per-minute quota',
    'quota',
  ]) {
    const message = `HTTP 429: You exceeded your ${quota}; resets in 7 minutes`;
    const failure = classifyHarnessFailure({ harness: 'droid', message, now });
    assert.equal(failure?.kind, 'usage-limit', message);
    assert.equal(failure.resetsAt, now + 420_000);
    assert.equal(failure.wakeAt, now + 480_000);
  }
});

test('auth refusals beat rate limits, including a wrapped provider error', () => {
  for (const message of [
    'HTTP 401',
    'HTTP 401: credentials required',
    'HTTP 403: check your API key',
    'HTTP 403: Bad credentials',
    'HTTP 403: invalid credentials',
    'Invalid API key',
    'API key has expired',
    'invalid_token',
    'OAuth token expired',
    'Expired OAuth session',
    'Login expired',
    'Unauthorized',
    'Authentication failed',
    'Not signed in',
    'Sign in again',
  ]) {
    const failure = classifyHarnessFailure({
      harness: 'claude',
      message: 'HTTP 429',
      error: new Error(message),
    });
    assert.equal(failure?.kind, 'auth-error', message);
    assert.equal(failure.summary, 'Claude Code needs you to sign in again');
  }
});

test('a standalone HTTP status is recognized even after another message', () => {
  for (const [reason, message] of [
    ['Upstream request failed', '401'],
    ['401', 'Upstream request failed'],
  ]) {
    const failure = classifyHarnessFailure({ harness: 'droid', error: new Error(reason), message });
    assert.equal(failure?.kind, 'auth-error');
    assert.equal(failure.detail, reason);
  }
});

test('retry advice does not establish a usage limit', () => {
  for (const message of [
    'HTTP 503: maintenance; try again at 2026-05-12T12:07:00Z',
    'HTTP 503: could not load rate-limit status; try again at 2026-05-12T12:07:00Z',
    'Try again at 5:30 PM',
  ]) {
    const failure = classifyHarnessFailure({ harness: 'droid', message, now });
    assert.equal(failure?.kind, 'unknown', message);
    assert.equal(failure.wakeAt, undefined);
  }
});

test('textual refusals beat crashes without guessing a reset from a clock time or log timestamp', () => {
  for (const message of [
    'HTTP 429',
    'Rate limit reached',
    'Usage limited',
    'Hit your rate limit',
    'Weekly Limit Exhausted',
    'Monthly Limit Exhausted',
    'Too many requests',
    'HTTP 429: try again at 5:30 PM',
    'HTTP 429: resets in 1 minute 30 seconds',
    'Usage limit hit; resets at 2026-05-12T12:15:00',
    '2026-05-12T12:10:00Z: usage limit reached',
    'HTTP 429: try again at 2026-05-12T11:59:59Z',
  ]) {
    const failure = classifyHarnessFailure({ harness: 'devin', message, exitCode: 1, now });
    assert.equal(failure?.kind, 'usage-limit', message);
    assert.equal(failure.resetsAt, undefined);
    assert.equal(failure.wakeAt, undefined);
  }
});

test('only clear reset times schedule a wake, with explicit fields taking precedence', () => {
  for (const message of [
    'HTTP 429: try again at 2026-05-12T12:07:00Z',
    'Rate limit exceeded; resets at 2026-05-12T14:07:00+02:00',
    'Usage limit reached; resets in 7 minutes',
    'HTTP 429: resets in 420 seconds',
  ]) {
    const failure = classifyHarnessFailure({ harness: 'opencode', message, now });
    assert.ok(failure && failure.wakeAt !== undefined, message);
    assert.equal(failure.resetsAt, now + 420_000);
    assert.equal(failure.wakeAt, now + 480_000);
  }
  const seconds = classifyHarnessFailure({
    harness: 'codex',
    message: 'Usage limit reached; resets in 402 seconds',
    now,
  });
  assert.equal(seconds?.resetsAt, now + 402_000);
  const failure = classifyHarnessFailure({
    harness: 'codex',
    message: 'Usage limit reached; resets in 1 minute',
    resetsAt: now + 5000,
    now,
  });
  assert.equal(failure?.wakeAt, now + 65_000);
});

test('an impossible ISO calendar date does not become a later reset', () => {
  const failure = classifyHarnessFailure({
    harness: 'claude',
    message: 'HTTP 429: resets at 2026-02-30T12:07:00Z',
    now: Date.parse('2026-03-02T12:00:00Z'),
  });
  assert.equal(failure?.kind, 'usage-limit');
  assert.ok(!('resetsAt' in failure) && !('wakeAt' in failure));
});

test('a non-finite clock does not report or schedule a reset', () => {
  for (const reset of [
    { resetsAt: now + 10_000, message: 'HTTP 429' },
    { message: 'HTTP 429: resets at 2026-05-12T12:07:00Z' },
    { message: 'HTTP 429: resets in 7 minutes' },
  ]) {
    const failure = classifyHarnessFailure({ harness: 'codex', ...reset, now: NaN });
    assert.equal(failure?.kind, 'usage-limit');
    assert.ok(!('resetsAt' in failure) && !('wakeAt' in failure), reset.message);
  }
});

test('process exits, signals and IPC failures identify a crashed harness', () => {
  for (const input of [
    { exitCode: 2 },
    { signal: 'SIGKILL' },
    { signal: 'SIGTERM' },
    { signal: 'SIGSEGV' },
    { error: { code: 'EPIPE' } },
    { error: new Error('spawn opencode ENOENT') },
    { error: 'read ECONNRESET' },
    { message: 'Unexpected EOF' },
    { message: 'Process exited' },
    { message: 'Process exited with code 2' },
    { message: 'Codex exited with code 1.' },
    { message: 'OpenCode exited (1). panic: out of range' },
    { message: 'Daemon disconnected' },
    { message: 'Server crashed' },
    { message: 'Killed' },
  ]) {
    const failure = classifyHarnessFailure({ harness: 'opencode', ...input });
    assert.equal(failure?.kind, 'crash');
    assert.equal(failure.summary, 'OpenCode crashed');
    assert.ok(failure.detail);
  }
});

test('a successful process exit does not count as a crash', () => {
  for (const input of [
    { exitCode: 0, message: 'Process exited with code 0' },
    { message: 'Process exited with code 0' },
    { exitCode: 0, message: 'Process exited' },
    { message: 'Codex exited with code 0.' },
    { message: 'OpenCode exited (0).' },
  ]) {
    assert.equal(classifyHarnessFailure({ harness: 'opencode', ...input })?.kind, 'unknown');
  }
});

test('detail removes credentials and stack frames before truncation', () => {
  const failure = classifyHarnessFailure({
    harness: 'devin',
    error:
      '  Invalid API key: sk-test-example\nAuthorization: Bearer private.value\nfk-example token=abc123 API key = hidden access_token=Bearer another.private\n    at run (/local/path:1:2)',
  });
  assert.ok(failure);
  assert.match(failure.detail, /^Invalid API key:/);
  assert.doesNotMatch(
    failure.detail,
    /bearer|private|sk-|fk-|example|abc123|hidden|\n|local\/path/i,
  );
  const signal = classifyHarnessFailure({ harness: 'devin', signal: 'SIGTERM\nfk-example' });
  assert.equal(signal?.detail, 'SIGTERM [redacted]');
  const long = classifyHarnessFailure({ harness: 'devin', message: 'x'.repeat(300) });
  assert.equal(long?.detail.length, 240);
});

test('detail redacts opaque values in environment assignments and spaced flags', () => {
  for (const assignment of [
    'ANTHROPIC_API_KEY=',
    'OPENAI_API_KEY=',
    'FOO_TOKEN=',
    'SERVICE_DB_PASSWORD=',
    '--api-key ',
    '--token ',
    '--token = ',
    '--password ',
  ]) {
    for (const quote of ['', '"', "'"]) {
      const value = quote ? 'demo phrase' : 'demo-opaque-key';
      const failure = classifyHarnessFailure({
        harness: 'devin',
        message: `Launch failed: ${assignment}${quote}${value}${quote}; retry later`,
      });
      assert.equal(
        failure?.detail,
        `Launch failed: ${assignment}${quote}[redacted]${quote}; retry later`,
      );
    }
  }
});

test('detail collapses next-line whitespace and removes next-line stack frames', () => {
  const failure = classifyHarnessFailure({
    harness: 'devin',
    message: 'Request\u0085 \u0085failed\u0085    at run (/local/path:1:2)',
  });
  assert.equal(failure?.detail, 'Request failed');
});

test('unrelated errors and a 403 without an auth refusal stay paused on the same harness', () => {
  const failure = classifyHarnessFailure({
    harness: 'devin',
    message: '  HTTP 403: region blocked  ',
    exitCode: 0,
    signal: ' ',
    resetsAt: now + 1000,
    now,
  });
  assert.ok(failure && failure.wakeAt === undefined);
  assert.equal(failure.kind, 'unknown');
  assert.equal(failure.harness, 'devin');
  assert.equal(failure.detail, 'HTTP 403: region blocked');
  for (const message of [
    'Request failed',
    'Invalid key in settings',
    'HTTP 4290',
    'HTTP 403: Check your API key permissions for this project',
    'HTTP 403: Resource not accessible by personal access token',
  ]) {
    assert.equal(
      classifyHarnessFailure({ harness: 'codex', error: new Error(message) })?.kind,
      'unknown',
      message,
    );
  }
});
