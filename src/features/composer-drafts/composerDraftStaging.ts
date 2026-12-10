import { createCropMutations, createPendingAdditions } from '../../hooks/attachmentStaging';
import type { ComposerDraftImage, ComposerDraftPastedFile } from './composerDrafts';

export interface ComposerDraftStagingEntry {
  additions: ReturnType<typeof createPendingAdditions>;
  crops: ReturnType<typeof createCropMutations>;
  nextSequence: number;
  cropOwners: Map<string, symbol>;
  revision: number;
  settled: Map<number, ComposerDraftImage | ComposerDraftPastedFile>;
}

// In-flight encodes and crops are promises, so they cannot live in the serializable
// draft record. This keyed owner is what lets them settle into the chat they began in.
const entries = new Map<string, ComposerDraftStagingEntry>();

export function composerDraftStagingEntry(
  key: string,
  minimumNextSequence = 0,
): ComposerDraftStagingEntry {
  const existing = entries.get(key);
  if (existing) {
    existing.nextSequence = Math.max(existing.nextSequence, minimumNextSequence);
    return existing;
  }
  const entry: ComposerDraftStagingEntry = {
    additions: createPendingAdditions(),
    crops: createCropMutations(),
    nextSequence: minimumNextSequence,
    cropOwners: new Map(),
    revision: 0,
    settled: new Map(),
  };
  entries.set(key, entry);
  return entry;
}

export function reserveComposerDraftSequence(entry: ComposerDraftStagingEntry): number {
  const sequence = entry.nextSequence;
  entry.nextSequence += 1;
  return sequence;
}

export function rekeyComposerDraftStaging(from: string, to: string): void {
  const entry = entries.get(from);
  if (!entry) return;
  entries.delete(from);
  entries.set(to, entry);
}

export function invalidateComposerDraftStaging(key: string): void {
  entries.get(key)?.additions.invalidate();
}

export function deleteComposerDraftStaging(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  entry.additions.invalidate();
  entries.delete(key);
}
