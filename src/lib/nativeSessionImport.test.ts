import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { bridge } from './bridge';
import {
  formatCheckedHarnesses,
  importNativeSession,
  listNativeSessions,
} from './nativeSessionImport';

test('importNativeSession rejects immediately on any matching bridge error event', async () => {
  const originalSendIfConnected = bridge.sendIfConnected;
  const originalSubscribe = bridge.subscribe;
  let listener: ((event: ServerEvent) => void) | null = null;
  const sent: ClientCommand[] = [];

  bridge.subscribe = (fn) => {
    listener = fn;
    return () => {
      listener = null;
    };
  };
  bridge.sendIfConnected = (command) => {
    sent.push(command);
    if (command.type === 'sessions.importNative') {
      listener?.({
        type: 'error',
        requestId: command.requestId,
        code: 'validation.invalid_command',
        message: 'nativeSessionId is invalid',
      });
    }
    return true;
  };

  try {
    await assert.rejects(
      importNativeSession({ provider: 'claude', nativeSessionId: 'bad-id' }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === 'nativeSessionId is invalid' &&
        (error as { code?: string }).code === 'validation.invalid_command',
    );
    assert.equal(sent.length, 1);
  } finally {
    bridge.sendIfConnected = originalSendIfConnected;
    bridge.subscribe = originalSubscribe;
  }
});

test('listNativeSessions returns sessions and exactLookup metadata from bridge event', async () => {
  const originalSendIfConnected = bridge.sendIfConnected;
  const originalSubscribe = bridge.subscribe;
  let listener: ((event: ServerEvent) => void) | null = null;

  bridge.subscribe = (fn) => {
    listener = fn;
    return () => {
      listener = null;
    };
  };
  bridge.sendIfConnected = (command) => {
    if (command.type === 'sessions.listNative') {
      listener?.({
        type: 'sessions.nativeList',
        requestId: command.requestId,
        sessions: [],
        exactLookup: {
          nativeSessionId: '11111111-2222-3333-4444-555555555555',
          checkedProviders: ['claude', 'codex', 'opencode', 'droid'],
        },
      });
    }
    return true;
  };

  try {
    const res = await listNativeSessions({ query: '11111111-2222-3333-4444-555555555555' });
    assert.deepEqual(res.sessions, []);
    assert.deepEqual(res.exactLookup, {
      nativeSessionId: '11111111-2222-3333-4444-555555555555',
      checkedProviders: ['claude', 'codex', 'opencode', 'droid'],
    });
  } finally {
    bridge.sendIfConnected = originalSendIfConnected;
    bridge.subscribe = originalSubscribe;
  }
});

test('formatCheckedHarnesses lists checked harnesses in natural English', () => {
  assert.equal(formatCheckedHarnesses(['claude']), 'Claude Code');
  assert.equal(formatCheckedHarnesses(['droid', 'claude']), 'Claude Code or Droid CLI');
  assert.equal(
    formatCheckedHarnesses(['droid', 'opencode', 'codex', 'claude']),
    'Claude Code, Codex, OpenCode, or Droid CLI',
  );
});
