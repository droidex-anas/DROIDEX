import assert from 'node:assert/strict';
import test from 'node:test';
import { watchNativeBrowser, type NativeBrowserFrame } from './nativeBrowser';

test('preview watchers share capture and release all frame listeners when stopped', () => {
  const commands: boolean[] = [];
  const listeners = new Set<(frame: NativeBrowserFrame) => void>();
  const received: string[] = [];
  const globals = globalThis as typeof globalThis & { window?: unknown };
  const previousWindow = globals.window;
  globals.window = {
    droidex: {
      nativeBrowserWatch: async (_id: string, watching: boolean) => {
        commands.push(watching);
      },
      onNativeBrowserFrame: (handler: (frame: NativeBrowserFrame) => void) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
    },
  };
  const frame = {
    browserSessionId: 'preview-page',
    image: new Uint8Array(),
    width: 1280,
    height: 800,
  };
  try {
    const stopFirst = watchNativeBrowser(frame.browserSessionId, () => received.push('first'));
    const stopSecond = watchNativeBrowser(frame.browserSessionId, () => received.push('second'));
    assert.deepEqual(commands, [true]);
    for (const listener of listeners) listener(frame);
    assert.deepEqual(received, ['first', 'second']);

    stopFirst();
    stopFirst();
    assert.deepEqual(commands, [true]);
    for (const listener of listeners) listener(frame);
    assert.deepEqual(received, ['first', 'second', 'second']);

    stopSecond();
    assert.deepEqual(commands, [true, false]);
    assert.equal(listeners.size, 0);
    const stopNext = watchNativeBrowser(frame.browserSessionId, () => received.push('next'));
    stopNext();
    assert.deepEqual(commands, [true, false, true, false]);
    assert.equal(listeners.size, 0);
  } finally {
    globals.window = previousWindow;
  }
});
