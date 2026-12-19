import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { bridge } from './bridge';
import { importNativeSession } from './nativeSessionImport';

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
