import { onDesktopWindowFocus } from './desktop';

// A page in the built-in browser takes the keyboard, and with it the document's
// focus, while the user is still in DROIDEX. Only the window knows that.
let isWindowFocused = false;

/** The user is in DROIDEX, not in another app. */
export function isAppInForeground(
  doc: Pick<Document, 'visibilityState' | 'hasFocus'> = document,
): boolean {
  return doc.visibilityState === 'visible' && (doc.hasFocus() || isWindowFocused);
}

/** Calls back when that may have changed. The toaster always listens, which keeps it true. */
export function onAppFocusChange(callback: () => void): () => void {
  isWindowFocused ||= document.hasFocus();
  const stop = onDesktopWindowFocus((focused) => {
    isWindowFocused = focused;
    callback();
  });
  window.addEventListener('blur', callback);
  window.addEventListener('focus', callback);
  return () => {
    stop();
    window.removeEventListener('blur', callback);
    window.removeEventListener('focus', callback);
  };
}
