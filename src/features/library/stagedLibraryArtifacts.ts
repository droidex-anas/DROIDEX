import { useSyncExternalStore } from 'react';
import { artifactFilename, untitledExt } from './artifactFilename';
import type { ArtifactRecord, LibraryAttachmentRef } from '@droidex/protocol';

export interface StagedLibraryArtifact {
  artifact: ArtifactRecord;
  /** Exact version pinned when the user attached this artifact to the draft. */
  version?: number;
  content?: string;
  /** Non-empty when verification found the artifact or its backing file missing. */
  missingReason?: string;
}

export function pinnedArtifactVersion(item: StagedLibraryArtifact): number {
  return item.version ?? item.artifact.currentVersion;
}

/** The files to deliver beside a prompt. A design has none; its tag in the text is enough. */
export function toLibraryAttachmentRefs(
  items: readonly StagedLibraryArtifact[],
): LibraryAttachmentRef[] {
  return items
    .filter(({ artifact }) => artifact.kind !== 'design')
    .map((item) => ({
      artifactId: item.artifact.id,
      version: pinnedArtifactVersion(item),
      title: item.artifact.title,
      kind: item.artifact.kind,
      mimeType: item.artifact.mimeType,
    }));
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

function withPinnedVersion(item: StagedLibraryArtifact): StagedLibraryArtifact {
  return item.version !== undefined ? item : { ...item, version: item.artifact.currentVersion };
}

/** Stages an artifact directly onto an active composer target (e.g. `chat:<appSessionId>`). */
export function stageLibraryArtifact(targetKey: string, item: StagedLibraryArtifact): void {
  stageLibraryArtifacts(targetKey, [item]);
}

/** Stages multiple artifacts onto a composer target in one update while preserving existing items. */
export function stageLibraryArtifacts(
  targetKey: string,
  items: readonly StagedLibraryArtifact[],
): void {
  if (items.length === 0) return;
  byTarget = {
    ...byTarget,
    [targetKey]: mergeUnique(byTarget[targetKey] ?? NONE, items.map(withPinnedVersion)),
  };
  notify();
}

/** Marks staged artifacts with missing-file reasons so the user can see and remove broken chips. */
export function setStagedLibraryArtifactErrors(
  targetKey: string,
  errorsByArtifactId: ReadonlyMap<string, string>,
): void {
  const existing = byTarget[targetKey];
  if (!existing?.length) return;
  const next = existing.map((item) => {
    const missingReason = errorsByArtifactId.get(item.artifact.id);
    return item.missingReason === missingReason ? item : { ...item, missingReason };
  });
  if (next.every((item, i) => item === existing[i])) return;
  byTarget = { ...byTarget, [targetKey]: next };
  notify();
}

/** Gives every draft that has this artifact staged its newer copy. */
export function refreshStagedLibraryArtifact(item: StagedLibraryArtifact): void {
  for (const [targetKey, staged] of Object.entries(byTarget)) {
    if (staged?.some(({ artifact }) => artifact.id === item.artifact.id))
      stageLibraryArtifact(targetKey, item);
  }
}

/** Queues an artifact for the next draft composer that activates (e.g. after START_CHAT). */
export function stageLibraryArtifactForNextDraft(item: StagedLibraryArtifact): void {
  pendingForNextDraft = [...mergeUnique(pendingForNextDraft, [withPinnedVersion(item)])];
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

/** Takes the files a prompt carried off the draft; one staged while it was being sent stays. */
export function clearSentLibraryArtifacts(
  targetKey: string,
  sent: readonly StagedLibraryArtifact[],
): void {
  const existing = byTarget[targetKey];
  if (!existing) return;
  const left = existing.filter(
    (item) =>
      !sent.some(
        ({ artifact, version }) => artifact.id === item.artifact.id && version === item.version,
      ),
  );
  byTarget = { ...byTarget, [targetKey]: left.length > 0 ? left : undefined };
  notify();
}

/** What a prompt that is only Library files says to the agent; the user never typed it. */
export function libraryOnlyPrompt(count: number): string {
  return `Please review and work with the attached Library artifact${count === 1 ? '' : 's'}.`;
}

/**
 * Formats attached Library artifacts cleanly for the outgoing prompt only
 * (never dumped into the visible composer draft box). They follow the user's
 * words, so /visualize and a harness's own commands still open the prompt.
 */
export function formatLibraryArtifactsForPrompt(
  items: readonly StagedLibraryArtifact[],
  userText: string,
): string {
  if (items.length === 0) return userText;
  const blocks = items.map((item) => {
    const { artifact, content } = item;
    const versionTag = `v${String(pinnedArtifactVersion(item))}`;
    const attrs = [
      `id="${artifact.id}"`,
      `kind="${artifact.kind}"`,
      `title="${artifact.title.replaceAll('"', "'")}"`,
      `version="${versionTag}"`,
      ...(artifactFilename(artifact) === artifactFilename({ ...artifact, ext: '' })
        ? []
        : [`ext="${untitledExt(artifact)}"`]),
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
  return [userText.trim() || libraryOnlyPrompt(items.length), ...blocks].join('\n\n');
}
