// Renderer state must also load in node and jsdom tests, where localStorage is
// either absent or installed as a value on globalThis rather than as window.
export function getLocalStorage(): Storage | undefined {
  if (typeof window !== 'undefined') return window.localStorage;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  return descriptor && 'value' in descriptor ? (descriptor.value as Storage) : undefined;
}
