import assert from 'node:assert/strict';
import test from 'node:test';

import { UsageLimitError } from '../providers/usageLimit.js';
import { classifyHarnessFailure, shouldWaitForReset } from './harnessFailures.js';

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

test('a typed refusal overrides billing text and wakes a minute after the one-hour boundary', () => {
  const error = new UsageLimitError('Payment required', { resetsAt: now + hour });
  const failure = classifyHarnessFailure({ harness: 'codex', error, now });
  assert.ok(failure && shouldWaitForReset(failure));
  assert.deepEqual(failure, {
    kind: 'usage-limit',
    harness: 'codex',
    summary: 'Codex hit its usage limit',
    detail: 'Payment required',
    resetsAt: now + hour,
    wakeAt: now + hour + 60_000,
  });
});

test('typed turn fields work without the original error', () => {
  const failure = classifyHarnessFailure({
    harness: 'droid',
    errorKind: 'usage_limit',
    message: 'Unauthorized',
    resetsAt: now + 10_000,
    now,
  });
  assert.ok(failure && shouldWaitForReset(failure));
  assert.equal(failure.wakeAt, now + 70_000);
});

test('a later reset is reported but never scheduled', () => {
  const error = new UsageLimitError('Limit reached', { resetsAt: now + hour + 1 });
  const failure = classifyHarnessFailure({ harness: 'claude', error, now });
  assert.ok(failure && !shouldWaitForReset(failure));
  assert.equal(failure.resetsAt, now + hour + 1);
  assert.ok(!('wakeAt' in failure));
});

test('past, current, missing and non-finite resets leave no reset or wake', () => {
  for (const resetsAt of [now - 1, now, undefined, Infinity, NaN]) {
    const error = new UsageLimitError('Limit reached', { resetsAt });
    const failure = classifyHarnessFailure({ harness: 'codex', error, now });
    assert.ok(failure && !shouldWaitForReset(failure));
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

test('auth refusals beat rate limits, including a wrapped provider error', () => {
  for (const message of [
    'HTTP 401: credentials required',
    'HTTP 403: check your API key',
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

test('textual refusals beat crashes without guessing a reset from a clock time or log timestamp', () => {
  for (const message of [
    'HTTP 429',
    'Rate limit reached',
    'Weekly Limit Exhausted',
    'Monthly Limit Exhausted',
    'Too many requests',
    'Try again at 5:30 PM',
    'HTTP 429: resets in 1 minute 30 seconds',
    'Usage limit resets at 2026-05-12T12:15:00',
    '2026-05-12T12:10:00Z: usage limit reached',
    'Try again at 2026-05-12T11:59:59Z',
  ]) {
    const failure = classifyHarnessFailure({ harness: 'devin', message, exitCode: 1, now });
    assert.equal(failure?.kind, 'usage-limit', message);
    assert.equal(failure.resetsAt, undefined);
    assert.ok(!shouldWaitForReset(failure));
  }
});

test('only clear reset times schedule a wake, with explicit fields taking precedence', () => {
  for (const message of [
    'Try again at 2026-05-12T12:07:00Z',
    'Rate limit resets at 2026-05-12T14:07:00+02:00',
    'Usage limit resets in 7 minutes',
    'HTTP 429: resets in 420 seconds',
  ]) {
    const failure = classifyHarnessFailure({ harness: 'opencode', message, now });
    assert.ok(failure && shouldWaitForReset(failure), message);
    assert.equal(failure.resetsAt, now + 420_000);
    assert.equal(failure.wakeAt, now + 480_000);
  }
  const seconds = classifyHarnessFailure({
    harness: 'codex',
    message: 'Usage limit resets in 402 seconds',
    now,
  });
  assert.equal(seconds?.resetsAt, now + 402_000);
  const failure = classifyHarnessFailure({
    harness: 'codex',
    message: 'Usage limit resets in 1 minute',
    resetsAt: now + 5000,
    now,
  });
  assert.equal(failure?.wakeAt, now + 65_000);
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

test('detail removes credentials and stack frames before truncation', () => {
  const failure = classifyHarnessFailure({
    harness: 'devin',
    error:
      '  Invalid API key: sk-test-example\nAuthorization: Bearer private.value\nfk-example token=abc123 API key = hidden\n    at run (/local/path:1:2)',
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

test('unrelated errors and a 403 without auth context stay paused on the same harness', () => {
  const failure = classifyHarnessFailure({
    harness: 'devin',
    message: '  HTTP 403: region blocked  ',
    exitCode: 0,
    signal: ' ',
    resetsAt: now + 1000,
    now,
  });
  assert.ok(failure && !shouldWaitForReset(failure));
  assert.equal(failure.kind, 'unknown');
  assert.equal(failure.harness, 'devin');
  assert.equal(failure.detail, 'HTTP 403: region blocked');
  for (const message of ['Request failed', 'Invalid key in settings', 'HTTP 4290']) {
    assert.equal(
      classifyHarnessFailure({ harness: 'codex', error: new Error(message) })?.kind,
      'unknown',
    );
  }
});
