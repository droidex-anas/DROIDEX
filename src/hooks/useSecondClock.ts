import { useSyncExternalStore } from 'react';
import { useDocumentVisible } from './useDocumentVisible';

// Every running timer reads one clock, so two that show the same agent can never
// be a second apart, and a screen full of them costs one tick.
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function tick(): void {
  now = Date.now();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(tick, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

function readClock(): number {
  // Stopped while nothing ran, so the first reader brings it up to date.
  if (timer === undefined && Date.now() - now >= 1000) now = Date.now();
  return now;
}

const neverTicks = () => () => undefined;

/** The current time, ticking once a second while `active` and the window shows. */
export function useSecondClock(active: boolean): number {
  const visible = useDocumentVisible();
  return useSyncExternalStore(active && visible ? subscribe : neverTicks, readClock, readClock);
}
