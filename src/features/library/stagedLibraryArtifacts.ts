import { useSyncExternalStore } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';

export interface StagedLibraryArtifact {
  artifact: ArtifactRecord;
  content?: string;
}

const NONE: readonly StagedLibraryArtifact[] = [];
let byTarget: Readonly<Record<string, readonly StagedLibraryArtifact[] | undefined>> = {};
let pendingForNextDraft: StagedLibraryArtifact[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function mergeUnique(
  current: readonly StagedLibraryArtifact[],
  incoming: readonly StagedLibraryArtifact[],
): readonly StagedLibraryArtifact[] {
  const next = [...current];
  for (const item of incoming) {
    const idx = next.findIndex((existing) => existing.artifact.id === item.artifact.id);
    if (idx >= 0) next[idx] = item;
    else next.push(item);
  }
  return next;
}

function stagedLibraryArtifacts(
  targetKey: string | null | undefined,
): readonly StagedLibraryArtifact[] {
  if (!targetKey) return NONE;
  return byTarget[targetKey] ?? NONE;
}

export function useStagedLibraryArtifacts(
  targetKey: string | null | undefined,
): readonly StagedLibraryArtifact[] {
  return useSyncExternalStore(
    subscribe,
    () => stagedLibraryArtifacts(targetKey),
    () => NONE,
  );
}

/** Stages an artifact directly onto an active composer target (e.g. `chat:<appSessionId>`). */
export function stageLibraryArtifact(targetKey: string, item: StagedLibraryArtifact): void {
  const existing = byTarget[targetKey] ?? NONE;
  byTarget = { ...byTarget, [targetKey]: mergeUnique(existing, [item]) };
  notify();
}

/** Gives a staged artifact its newer copy; one that is not staged stays out. */
export function updateStagedLibraryArtifact(targetKey: string, item: StagedLibraryArtifact): void {
  if (byTarget[targetKey]?.some(({ artifact }) => artifact.id === item.artifact.id))
    stageLibraryArtifact(targetKey, item);
}

/** Queues an artifact for the next draft composer that activates (e.g. after START_CHAT). */
export function stageLibraryArtifactForNextDraft(item: StagedLibraryArtifact): void {
  pendingForNextDraft = [...mergeUnique(pendingForNextDraft, [item])];
  notify();
}

/** Moves any queued next-draft artifacts onto `targetKey` once that draft composer is mounted. */
export function claimPendingLibraryArtifacts(targetKey: string): boolean {
  if (pendingForNextDraft.length === 0) return false;
  const queued = pendingForNextDraft;
  pendingForNextDraft = [];
  const existing = byTarget[targetKey] ?? NONE;
  byTarget = { ...byTarget, [targetKey]: mergeUnique(existing, queued) };
  notify();
  return true;
}

export function removeStagedLibraryArtifact(targetKey: string, artifactId: string): void {
  const existing = byTarget[targetKey];
  if (!existing) return;
  const filtered = existing.filter((item) => item.artifact.id !== artifactId);
  if (filtered.length === existing.length) return;
  byTarget = { ...byTarget, [targetKey]: filtered.length > 0 ? filtered : undefined };
  notify();
}

export function clearStagedLibraryArtifacts(targetKey: string): void {
  if (!byTarget[targetKey]) return;
  const next = { ...byTarget };
  Reflect.deleteProperty(next, targetKey);
  byTarget = next;
  notify();
}

/**
 * Formats attached Library artifacts cleanly for the outgoing prompt only
 * (never dumped into the visible composer draft box).
 */
export function formatLibraryArtifactsForPrompt(
  items: readonly StagedLibraryArtifact[],
  userText: string,
): string {
  if (items.length === 0) return userText;
  const blocks = items.map(({ artifact, content }) => {
    const versionTag = `v${String(artifact.currentVersion)}`;
    const attrs = [
      `id="${artifact.id}"`,
      `kind="${artifact.kind}"`,
      `title="${artifact.title.replaceAll('"', "'")}"`,
      `version="${versionTag}"`,
      ...(artifact.designLink
        ? [`canvasId="${artifact.designLink.canvasId}"`, `frameId="${artifact.designLink.frameId}"`]
        : []),
    ].join(' ');
    const excerpt = (content ?? artifact.previewText).trim();
    const capped = excerpt.length > 2_000 ? `${excerpt.slice(0, 2_000)}\n…` : excerpt;
    return capped
      ? `<library-artifact ${attrs}>\n${capped}\n</library-artifact>`
      : `<library-artifact ${attrs} />`;
  });
  const prefix = blocks.join('\n\n');
  const trimmed = userText.trim();
  if (!trimmed) {
    return `${prefix}\n\nPlease review and work with the attached Library artifact${items.length === 1 ? '' : 's'}.`;
  }
  return `${prefix}\n\n${trimmed}`;
}
