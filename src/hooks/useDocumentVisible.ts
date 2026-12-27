import { useSyncExternalStore } from 'react';
import { isUserAway } from './useUserAway';

export function subscribeVisibilityChange(callback: () => void): () => void {
  document.addEventListener('visibilitychange', callback);
  return () => {
    document.removeEventListener('visibilitychange', callback);
  };
}

export function isDocumentVisible(): boolean {
  return document.visibilityState === 'visible';
}

function visibleServerSnapshot(): boolean {
  return true;
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeVisibilityChange, isDocumentVisible, visibleServerSnapshot);
}

// Poll on interval while visible, backing off by unfocusedStride when another
// window has focus (document.hidden stays false on macOS), and wake on focus.
// While nobody is there it stops: every git poll starts a dozen or more processes.
export function startFocusedPoll(
  intervalMs: number,
  unfocusedStride: number,
  onPoll: () => void,
  watchVisibility = true,
): () => void {
  let skipped = 0;
  let lastPollAt = Date.now();
  const pollNow = () => {
    skipped = 0;
    lastPollAt = Date.now();
    onPoll();
  };
  const onVisible = () => {
    if (!document.hidden) pollNow();
  };
  const onFocus = () => {
    if (document.hidden) return;
    if (Date.now() - lastPollAt < intervalMs) {
      skipped = 0;
      return;
    }
    pollNow();
  };
  const tick = () => {
    if (document.hidden || isUserAway()) return;
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
      skipped += 1;
      if (skipped < unfocusedStride) return;
    }
    pollNow();
  };
  const id = window.setInterval(tick, intervalMs);
  if (watchVisibility) document.addEventListener('visibilitychange', onVisible);
  const canListenFocus = typeof window.addEventListener === 'function';
  if (canListenFocus) window.addEventListener('focus', onFocus);
  return () => {
    window.clearInterval(id);
    if (watchVisibility) document.removeEventListener('visibilitychange', onVisible);
    if (canListenFocus) window.removeEventListener('focus', onFocus);
  };
}
