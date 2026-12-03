// Renderer state must also load in node and jsdom tests, where localStorage is
// either absent or installed as a value on globalThis rather than as window.
export function getLocalStorage(): Storage | undefined {
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage;
    } catch {
      // Denied or opaque-origin storage is absence, not a renderer failure.
    }
  }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  return descriptor && 'value' in descriptor ? (descriptor.value as Storage) : undefined;
}
