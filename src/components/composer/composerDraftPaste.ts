import type { AppState } from '../../hooks/useStore';
import { saveImageUnlessStale } from '../../hooks/attachmentStaging';
import { draftTileIds } from '../../features/tabs/tabNavigation';
import type {
  ComposerDraft,
  ComposerDraftImage,
  ComposerDraftKey,
  ComposerDraftPatch,
  ComposerDraftPastedFile,
} from '../../features/composer-drafts/composerDrafts';
import {
  composerDraftStagingEntry,
  type ComposerDraftStagingEntry,
} from '../../features/composer-drafts/composerDraftStaging';
import {
  desktopApi,
  isDesktop,
  isRemoteClient,
  discardAttachment,
  discardImage,
  saveAttachment,
  saveImage,
} from '../../lib/desktop';
import { localImageUrl } from '../../lib/localImage';
import type { CropRect, ImagePasteQuality } from '../../lib/images';
import { toast } from '../../lib/toast';

function composerDraftKeySessionId(key: string): string | null {
  return key.startsWith('chat:') ? key.slice('chat:'.length) : null;
}

function composerDraftKeyTileId(key: string): string | null {
  return key.startsWith('draft:') ? key.slice('draft:'.length) : null;
}

export interface ComposerDraftPasteHost {
  readKey: (targetKey: ComposerDraftKey) => { state: AppState; key: ComposerDraftKey };
  write: (
    targetKey: ComposerDraftKey,
    update: (draft: ComposerDraft) => ComposerDraftPatch,
  ) => void;
}

function composerDraftKeyActive(state: AppState, key: ComposerDraftKey): boolean {
  const sessionId = composerDraftKeySessionId(key);
  if (sessionId !== null) {
    if (!Object.hasOwn(state.sessions, sessionId)) return false;
    if (!Object.hasOwn(state.chatMetadata, sessionId)) return true;
    return state.chatMetadata[sessionId].deletedAt === undefined;
  }
  if (key.startsWith('teammate:')) return true;
  const tileId = composerDraftKeyTileId(key);
  return tileId !== null && draftTileIds(state).includes(tileId);
}

function insertOrdered<T extends { sequence: number }>(items: readonly T[], item: T): T[] {
  return [...items.filter((existing) => existing.sequence !== item.sequence), item].sort(
    (a, b) => a.sequence - b.sequence,
  );
}

function draftFrom(state: AppState, key: ComposerDraftKey): ComposerDraft | undefined {
  return state.composerDrafts[key];
}

async function readAttachmentDataUrl(path: string): Promise<string> {
  const api = desktopApi();
  if (!api?.readLocalImage) throw new Error('Reading attachments needs the desktop app');
  const image = await api.readLocalImage(localImageUrl(path));
  const { blobToDataUrl } = await import('../../lib/imageFiles');
  return blobToDataUrl(new Blob([new Uint8Array(image.data)], { type: image.mime }));
}

function staleOrInactive(
  state: AppState,
  key: ComposerDraftKey,
  entry: ComposerDraftStagingEntry,
  stamp: number,
): boolean {
  return entry.additions.isStale(stamp) || !composerDraftKeyActive(state, key);
}

async function waitForDraftAttachments(
  targetKey: ComposerDraftKey,
  cutoff: number,
  readKey: ComposerDraftPasteHost['readKey'],
) {
  const held = readKey(targetKey);
  const entry = composerDraftStagingEntry(
    held.key,
    draftFrom(held.state, held.key)?.nextSequence ?? 0,
  );
  await entry.additions.knownSettled();
  await entry.crops.waitBeforeCutoff(cutoff);
  return { held, entry };
}

function isPastedFile(
  item: ComposerDraftImage | ComposerDraftPastedFile,
): item is ComposerDraftPastedFile {
  return 'name' in item;
}

function isImage(item: ComposerDraftImage | ComposerDraftPastedFile): item is ComposerDraftImage {
  return !isPastedFile(item);
}

function mergeSettled<T extends { id: string; sequence: number }>(
  committed: readonly T[],
  settled: readonly T[],
  cutoff: number,
): T[] {
  const byId = new Map(committed.map((item) => [item.id, item]));
  for (const item of settled) {
    if (item.sequence < cutoff) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence);
}

export async function draftImagesReady(
  targetKey: ComposerDraftKey,
  cutoff: number,
  readKey: ComposerDraftPasteHost['readKey'],
) {
  const { held, entry } = await waitForDraftAttachments(targetKey, cutoff, readKey);
  const committed = (draftFrom(held.state, held.key)?.images ?? []).filter(
    (image) => image.sequence < cutoff,
  );
  return mergeSettled(committed, [...entry.settled.values()].filter(isImage), cutoff);
}

export async function draftFilesReady(
  targetKey: ComposerDraftKey,
  cutoff: number,
  readKey: ComposerDraftPasteHost['readKey'],
) {
  const { held, entry } = await waitForDraftAttachments(targetKey, cutoff, readKey);
  const committed = (draftFrom(held.state, held.key)?.pastedFiles ?? []).filter(
    (file) => file.sequence < cutoff,
  );
  return mergeSettled(committed, [...entry.settled.values()].filter(isPastedFile), cutoff);
}

const MAX_PASTED_FILE_BYTES = 40 * 1024 * 1024;

const isTooLarge = (error: unknown) =>
  error instanceof Error && error.message.includes('size limit');
const tooLarge = () =>
  isRemoteClient()
    ? 'That file is too large to send from here. Attach it on your laptop instead.'
    : 'That file is too large to paste. Drop it onto the composer instead.';

function stageImageBlob({
  targetKey,
  entry,
  stamp,
  blob,
  sequence,
  quality,
  readKey,
  write,
}: {
  targetKey: ComposerDraftKey;
  entry: ComposerDraftStagingEntry;
  stamp: number;
  blob: Blob;
  sequence: number;
  quality: ImagePasteQuality;
} & ComposerDraftPasteHost): void {
  if (!isDesktop()) {
    toast.error('Image attachments need the desktop app');
    return;
  }
  const task = (async () => {
    try {
      const { blobToDataUrl, processImage } = await import('../../lib/imageFiles');
      const raw = await blobToDataUrl(blob);
      const processed = await processImage(raw, quality);
      const path = await saveImageUnlessStale(
        entry.additions,
        stamp,
        () => saveImage(processed),
        discardImage,
      );
      if (path === null) return;
      const held = readKey(targetKey);
      if (staleOrInactive(held.state, held.key, entry, stamp)) {
        void discardImage(path);
        return;
      }
      const image = { id: crypto.randomUUID(), path, sequence };
      entry.settled.set(sequence, image);
      write(held.key, (current) => ({
        images: insertOrdered(current.images, image),
        nextSequence: Math.max(current.nextSequence, sequence + 1),
      }));
    } catch (error) {
      toast.error(
        isRemoteClient() && isTooLarge(error) ? tooLarge() : 'Could not attach that image',
      );
    }
  })();
  entry.additions.track(task);
}

function stageFileBlob({
  targetKey,
  entry,
  stamp,
  file,
  sequence,
  readKey,
  write,
}: {
  targetKey: ComposerDraftKey;
  entry: ComposerDraftStagingEntry;
  stamp: number;
  file: File;
  sequence: number;
} & ComposerDraftPasteHost): void {
  if (!isDesktop()) {
    toast.error('File attachments need the desktop app');
    return;
  }
  if (file.size > MAX_PASTED_FILE_BYTES) {
    toast.error(tooLarge());
    return;
  }
  const task = (async () => {
    try {
      const { blobToDataUrl } = await import('../../lib/imageFiles');
      const dataUrl = await blobToDataUrl(file);
      const path = await saveImageUnlessStale(
        entry.additions,
        stamp,
        () => saveAttachment(file.name, dataUrl),
        discardAttachment,
      );
      if (path === null) return;
      const held = readKey(targetKey);
      if (staleOrInactive(held.state, held.key, entry, stamp)) {
        void discardAttachment(path);
        return;
      }
      const attached = { id: crypto.randomUUID(), path, name: file.name, sequence };
      entry.settled.set(sequence, attached);
      write(held.key, (current) => ({
        pastedFiles: insertOrdered(current.pastedFiles, attached),
        nextSequence: Math.max(current.nextSequence, sequence + 1),
      }));
    } catch (error) {
      toast.error(isTooLarge(error) ? tooLarge() : 'Could not attach that file');
    }
  })();
  entry.additions.track(task);
}

export function stageDraftBlob(
  args: {
    kind: 'image' | 'file';
    targetKey: ComposerDraftKey;
    entry: ComposerDraftStagingEntry;
    stamp: number;
    blob: Blob;
    file?: File;
    sequence: number;
    quality: ImagePasteQuality;
  } & ComposerDraftPasteHost,
): void {
  const { kind, ...rest } = args;
  if (kind === 'image') {
    stageImageBlob({ ...rest, blob: args.blob });
    return;
  }
  if (args.file) stageFileBlob({ ...rest, file: args.file });
}

export async function cropDraftImage({
  targetKey,
  entry,
  id,
  rect,
  quality,
  readKey,
  write,
}: {
  targetKey: ComposerDraftKey;
  entry: ComposerDraftStagingEntry;
  id: string;
  rect: CropRect;
  quality: ImagePasteQuality;
} & ComposerDraftPasteHost): Promise<void> {
  const heldBefore = readKey(targetKey);
  const target = draftFrom(heldBefore.state, heldBefore.key)?.images.find(
    (image) => image.id === id,
  );
  if (!target) return;
  const owner = Symbol();
  const stamp = entry.additions.stamp();
  entry.cropOwners.set(id, owner);
  const task = (async () => {
    const { cropImage } = await import('../../lib/imageFiles');
    const cropped = await cropImage(await readAttachmentDataUrl(target.path), rect, quality);
    const path = await saveImageUnlessStale(
      entry.additions,
      stamp,
      () => saveImage(cropped),
      discardImage,
    );
    if (path === null) return;
    const held = readKey(targetKey);
    const existing = draftFrom(held.state, held.key)?.images.find((image) => image.id === id);
    if (
      !existing ||
      entry.cropOwners.get(id) !== owner ||
      !composerDraftKeyActive(held.state, held.key)
    ) {
      void discardImage(path);
      return;
    }
    entry.settled.set(existing.sequence, { ...existing, path });
    write(held.key, (current) => ({
      images: current.images.map((image) => (image.id === id ? { ...image, path } : image)),
    }));
    void discardImage(existing.path);
  })();
  entry.crops.track(target.sequence, task);
  try {
    await task;
  } finally {
    if (entry.cropOwners.get(id) === owner) entry.cropOwners.delete(id);
  }
}
