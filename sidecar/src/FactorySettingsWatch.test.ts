import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { startFactorySettingsWatcher } from './FactorySettingsWatch.js';

function controlledDirectoryWatch() {
  let onChange: ((filename: string | null) => void) | undefined;
  const errorListeners: ((error: unknown) => void)[] = [];
  const control = {
    closeCalls: 0,
    watchDirectory(root: string, listener: (filename: string | null) => void) {
      void root;
      onChange = listener;
      return {
        onError: (errorListener: (error: unknown) => void) => errorListeners.push(errorListener),
        close: () => {
          control.closeCalls += 1;
        },
      };
    },
    emit(filename: string | null): void {
      if (!onChange) throw new Error('Factory settings watch has not started');
      onChange(filename);
    },
    fail(error: Error): void {
      for (const listener of errorListeners) listener(error);
    },
  };
  return control;
}

function manualTimers() {
  let nextId = 0;
  const timers = new Map<number, () => void>();
  return {
    schedule(callback: () => void): NodeJS.Timeout {
      nextId += 1;
      timers.set(nextId, callback);
      return nextId as unknown as NodeJS.Timeout;
    },
    cancel(timer: NodeJS.Timeout): void {
      timers.delete(timer as unknown as number);
    },
    fire(): void {
      const [timer] = timers;
      if (!timer) throw new Error('No factory settings debounce is armed');
      timers.delete(timer[0]);
      timer[1]();
    },
    pending(): number {
      return timers.size;
    },
  };
}

function factoryDir(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'factory-settings-watch-'));
  mkdirSync(join(root, '.factory'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, '.factory');
}

test('settings events are debounced, foreign files are ignored, and close disarms the watch', (t) => {
  const timers = manualTimers();
  const directory = controlledDirectoryWatch();
  const triggers: number[] = [];
  const watcher = startFactorySettingsWatcher(
    {
      root: factoryDir(t),
      debounceMs: 100,
      onSettingsChanged: () => triggers.push(triggers.length + 1),
      schedule: (callback) => timers.schedule(callback),
      cancel: timers.cancel,
    },
    directory.watchDirectory,
  );
  assert.ok(watcher);
  t.after(() => watcher.close());

  directory.emit('settings.json');
  directory.emit('settings.json');
  directory.emit('history.json');
  assert.equal(triggers.length, 0);
  assert.equal(timers.pending(), 1);
  timers.fire();
  assert.deepEqual(triggers, [1]);

  directory.emit(null);
  timers.fire();
  assert.deepEqual(
    triggers,
    [1, 2],
    'an unidentified directory event is treated as possible settings',
  );

  directory.emit('settings.json');
  watcher.close();
  assert.equal(timers.pending(), 0);
  directory.emit('settings.json');
  assert.deepEqual(triggers, [1, 2]);
  assert.equal(directory.closeCalls, 1);
});

test('missing directories disable the watch and watcher errors are contained', (t) => {
  const missing = join(tmpdir(), `factory-settings-missing-${String(Date.now())}`);
  assert.equal(
    startFactorySettingsWatcher({ root: missing, onSettingsChanged: () => undefined }),
    null,
  );

  const errors: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => errors.push(args));
  const directory = controlledDirectoryWatch();
  const watcher = startFactorySettingsWatcher(
    { root: factoryDir(t), onSettingsChanged: () => undefined },
    directory.watchDirectory,
  );
  assert.ok(watcher);
  t.after(() => watcher.close());
  directory.fail(new Error('watch stream ended'));
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]?.[0]), /watch stream ended/);
  assert.equal(directory.closeCalls, 1);
});

test('a factory path that is not a directory is not watched', (t) => {
  const file = join(tmpdir(), `factory-settings-file-${String(Date.now())}`);
  writeFileSync(file, '');
  t.after(() => rmSync(file, { force: true }));
  assert.equal(
    startFactorySettingsWatcher({ root: file, onSettingsChanged: () => undefined }),
    null,
  );
});
