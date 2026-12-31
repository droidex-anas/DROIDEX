import { useSyncExternalStore } from 'react';

// Kept apart from the notes so the sidebar and the menu can open them without
// loading every release's text.
let open = false;
const listeners = new Set<() => void>();

export function setReleaseNotesOpen(next: boolean): void {
  open = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReleaseNotesOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open);
}
