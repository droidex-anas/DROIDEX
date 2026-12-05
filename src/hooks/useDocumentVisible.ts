import { useSyncExternalStore } from 'react';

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
export function startFocusedPoll(
  intervalMs: number,
  unfocusedStride: number,
  onPoll: () => void,
  watchVisibility = true,
): () => void {
  let skipped = 0;
  const wake = () => {
    skipped = 0;
    if (!document.hidden) onPoll();
  };
  const tick = () => {
    if (document.hidden) return;
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
      skipped += 1;
      if (skipped < unfocusedStride) return;
    }
    skipped = 0;
    onPoll();
  };
  const id = window.setInterval(tick, intervalMs);
  if (watchVisibility) document.addEventListener('visibilitychange', wake);
  const canListenFocus = typeof window.addEventListener === 'function';
  if (canListenFocus) window.addEventListener('focus', wake);
  return () => {
    window.clearInterval(id);
    if (watchVisibility) document.removeEventListener('visibilitychange', wake);
    if (canListenFocus) window.removeEventListener('focus', wake);
  };
}
