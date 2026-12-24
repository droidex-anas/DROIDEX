import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger, redactLogValue, type LogEntry } from './logger.js';

describe('structured logger', () => {
  it('emits structured JSON lines with component, level, message, and requestId', () => {
    const lines: string[] = [];
    const entries: LogEntry[] = [];
    const log = createLogger({
      component: 'sidecar.bridge',
      requestId: 'req-42',
      minLevel: 'info',
      sink: (line, entry) => {
        lines.push(line);
        entries.push(entry);
      },
    });

    log.debug('suppressed');
    log.info('bridge started', { port: 8765 });

    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0]) as LogEntry;
    assert.equal(parsed.level, 'info');
    assert.equal(parsed.component, 'sidecar.bridge');
    assert.equal(parsed.requestId, 'req-42');
    assert.equal(parsed.msg, 'bridge started');
    assert.deepEqual(parsed.fields, { port: 8765 });
    assert.equal(entries[0]?.component, 'sidecar.bridge');
  });

  it('recursively redacts sensitive keys and handles circular objects safely', () => {
    const circular: Record<string, unknown> = { ok: true, accessToken: 'secret-token' };
    circular.self = circular;

    const redacted = redactLogValue({
      authorization: 'Bearer abc',
      nested: { privateKey: 'pem', safe: 'visible', apiKey: 'k_123' },
      circular,
    }) as Record<string, unknown>;

    assert.equal(redacted.authorization, '[REDACTED]');
    assert.deepEqual(redacted.nested, {
      privateKey: '[REDACTED]',
      safe: 'visible',
      apiKey: '[REDACTED]',
    });
    const redCirc = redacted.circular as Record<string, unknown>;
    assert.equal(redCirc.ok, true);
    assert.equal(redCirc.accessToken, '[REDACTED]');
    assert.equal(redCirc.self, '[Circular]');
  });

  it('propagates bindings into child loggers', () => {
    const entries: LogEntry[] = [];
    const base = createLogger({
      component: 'relay',
      sink: (_line, entry) => entries.push(entry),
    });
    const child = base.child({ requestId: 'req-99' });
    child.warn('rate limited', { handle: 'alice' });

    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.component, 'relay');
    assert.equal(entries[0]?.requestId, 'req-99');
    assert.equal(entries[0]?.level, 'warn');
  });
});
