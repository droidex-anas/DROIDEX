import { useSyncExternalStore } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';

export interface OpenedArtifact {
  artifact: ArtifactRecord;
  /** The composer Add to chat attaches it to; without one, the next new chat. */
  draftKey: string | null;
  /** Where Add to chat puts it instead, for a chat with a composer of its own. */
  onAddToChat?: () => Promise<void>;
  /** Called with each newer copy the Library has while it is open. */
  onUpdated?: (artifact: ArtifactRecord) => void;
}

let opened: OpenedArtifact | null = null;
const listeners = new Set<() => void>();

function setOpened(next: OpenedArtifact | null): void {
  opened = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens an artifact at full size over the view on screen. One already open stays, with its edits. */
export function openArtifact(artifact: OpenedArtifact): void {
  if (!opened) setOpened(artifact);
}

/** Closes that opened artifact, not one opened since. */
export function closeArtifact(artifact: OpenedArtifact): void {
  if (opened === artifact) setOpened(null);
}

export function useOpenedArtifact(): OpenedArtifact | null {
  return useSyncExternalStore(
    subscribe,
    () => opened,
    () => null,
  );
}
