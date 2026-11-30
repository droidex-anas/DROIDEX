import { statSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { errMsg } from './errors.js';

export interface FactorySettingsWatcher {
  close(): void;
}

export interface FactorySettingsWatcherOptions {
  // Watched directory; defaults to ~/.factory. Injectable for tests.
  root?: string;
  debounceMs?: number;
  onSettingsChanged: () => void;
  schedule?: (callback: () => void, delayMs: number) => NodeJS.Timeout;
  cancel?: (timer: NodeJS.Timeout) => void;
}

interface WatchedFactoryDirectory {
  onError(listener: (error: unknown) => void): void;
  close(): void;
}

type WatchFactoryDirectory = (
  root: string,
  onChange: (filename: string | null) => void,
) => WatchedFactoryDirectory;

const SETTINGS_FILE = 'settings.json';
const DEFAULT_DEBOUNCE_MS = 150;

function watchFactoryDirectory(
  root: string,
  onChange: (filename: string | null) => void,
): WatchedFactoryDirectory {
  const watcher = watch(root, (_eventType, filename) => {
    onChange(filename);
  });
  return {
    onError(listener) {
      watcher.on('error', listener);
    },
    close() {
      watcher.close();
    },
  };
}

/**
 * Watches ~/.factory for external settings writes. The directory is watched
 * because Factory and editors may replace settings.json by atomic rename; the
 * file itself is never opened here.
 */
export function startFactorySettingsWatcher(
  options: FactorySettingsWatcherOptions,
  watchDirectory: WatchFactoryDirectory = watchFactoryDirectory,
): FactorySettingsWatcher | null {
  const root = options.root ?? join(homedir(), '.factory');
  try {
    if (!statSync(root).isDirectory()) return null;
  } catch {
    return null;
  }

  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const schedule = options.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const cancel = options.cancel ?? clearTimeout;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

  const report = (): void => {
    timer = undefined;
    if (!closed) options.onSettingsChanged();
  };
  const arm = (): void => {
    if (timer !== undefined) cancel(timer);
    timer = schedule(report, debounceMs);
  };

  let directory: WatchedFactoryDirectory;
  try {
    directory = watchDirectory(root, (filename) => {
      if (closed) return;
      // A null filename means the watcher could not identify the write; treat
      // it as a possible settings replacement rather than missing it.
      if (filename !== null && filename !== SETTINGS_FILE) return;
      arm();
    });
  } catch {
    return null;
  }

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== undefined) cancel(timer);
    timer = undefined;
    directory.close();
  };
  directory.onError((error) => {
    console.error(`Factory settings watcher failed; catalog refresh disabled: ${errMsg(error)}`);
    close();
  });
  return { close };
}
