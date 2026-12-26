import { useSyncExternalStore } from 'react';
import { desktopApi, isRemoteClient } from './desktop';

/** The release being offered (`version`), beside the one that runs (`current`). */
export type AppUpdate = { current: string; version: string } & (
  | { status: 'idle' | 'available' | 'preparing' | 'ready' | 'restarting' }
  | { status: 'downloading'; percent: number }
  | { status: 'failed'; error: string }
);

export type AppUpdateCheckResult = 'found' | 'current' | 'failed';

const CHECK_INTERVAL_MS = 15 * 60_000;
// Coming back to the window looks again unless the last answer is this fresh.
const FRESH_MS = 5 * 60_000;

// The main process owns the update; this is the last state it sent.
let update: AppUpdate | null = null;
let isConnected = false;
const listeners = new Set<() => void>();

// A phone shows the laptop's chats, never the laptop's own update.
function updater() {
  return isRemoteClient() ? undefined : desktopApi();
}

function publish(next: AppUpdate) {
  update = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const api = updater();
  if (api && !isConnected) {
    isConnected = true;
    api.onAppUpdate(publish);
    void api.getAppUpdate().then(publish);
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useAppUpdate(): AppUpdate | null {
  return useSyncExternalStore(subscribe, () => update);
}

/** What the update is doing, in a few words. */
export function appUpdateLabel(state: AppUpdate): string {
  switch (state.status) {
    case 'idle':
    case 'available':
      return `DROIDEX ${state.version}`;
    case 'downloading':
      return `Downloading ${state.version}`;
    case 'preparing':
      return `Preparing ${state.version}`;
    case 'ready':
      return `${state.version} is ready`;
    case 'restarting':
      return 'Restarting…';
    case 'failed':
      return 'Update failed';
  }
}

/** The app is about to quit into the new version, so no agent may start work. */
export function isAppUpdateInstalling(): boolean {
  return update?.status === 'restarting';
}

/** The same as a hook that leaves its component alone while a download ticks. */
export function useAppUpdateInstalling(): boolean {
  return useSyncExternalStore(subscribe, isAppUpdateInstalling);
}

export async function checkForAppUpdate(shouldDownload: boolean): Promise<AppUpdateCheckResult> {
  return (await updater()?.checkAppUpdate(shouldDownload)) ?? 'current';
}

export function downloadAppUpdate(): void {
  void updater()?.downloadAppUpdate();
}

export function restartToUpdate(): void {
  void updater()?.restartToUpdate();
}

/** Looks now, every 15 minutes, and when the user or the network comes back. */
export function startAutomaticAppUpdates(): () => void {
  let answeredAt = 0;
  const check = () => {
    void checkForAppUpdate(true).then((result) => {
      if (result !== 'failed') answeredAt = Date.now();
    });
  };
  const checkUnlessFresh = () => {
    if (Date.now() - answeredAt > FRESH_MS) check();
  };
  check();
  const timer = window.setInterval(check, CHECK_INTERVAL_MS);
  window.addEventListener('focus', checkUnlessFresh);
  window.addEventListener('online', checkUnlessFresh);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('focus', checkUnlessFresh);
    window.removeEventListener('online', checkUnlessFresh);
  };
}
