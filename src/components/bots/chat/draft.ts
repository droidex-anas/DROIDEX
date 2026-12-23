// What you are writing to the bot and the files that go with it, in its chat and
// about each job. It waits here while you are elsewhere in the app.

import { useCallback, useSyncExternalStore } from 'react';
import { useStoreSelector } from '../../../hooks/useStore';
import { discardAttachment, pathForFile, saveAttachment, saveImage } from '../../../lib/desktop';
import { isDurableAttachmentPath } from '../../../lib/fileKind';
import { blobToDataUrl, processImage } from '../../../lib/imageFiles';
import type { ImagePasteQuality } from '../../../lib/images';
import { toast } from '../../../lib/toast';

interface Draft {
  text: string;
  /** Their paths, in the order you added them. */
  files: readonly string[];
  /** How many are still being saved, which sending waits for. */
  saving: number;
}

/** The chat's own draft; a job's goes by the job's id. */
export const CHAT_DRAFT = 'chat';

const EMPTY: Draft = { text: '', files: [], saving: 0 };
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

export function readDraft(id: string): Draft {
  return drafts.get(id) ?? EMPTY;
}

export function editDraft(id: string, change: Partial<Draft>): void {
  drafts.set(id, { ...readDraft(id), ...change });
  listeners.forEach((listener) => {
    listener();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDraft(id: string): Draft {
  return useSyncExternalStore(subscribe, () => readDraft(id));
}

export function addPaths(id: string, paths: readonly string[]): void {
  editDraft(id, { files: [...new Set([...readDraft(id).files, ...paths])] });
}

export function removeFile(id: string, path: string): void {
  editDraft(id, { files: readDraft(id).files.filter((file) => file !== path) });
  if (isDurableAttachmentPath(path)) void discardAttachment(path);
}

/** A picture is copied, as a screenshot's own file may not last; another file stays where it is. */
async function keep(file: File, quality: ImagePasteQuality): Promise<string> {
  if (file.type.startsWith('image/'))
    return saveImage(await processImage(await blobToDataUrl(file), quality));
  return pathForFile(file) || saveAttachment(file.name, await blobToDataUrl(file));
}

async function addFiles(id: string, files: File[], quality: ImagePasteQuality): Promise<void> {
  editDraft(id, { saving: readDraft(id).saving + files.length });
  const kept = await Promise.allSettled(files.map((file) => keep(file, quality)));
  const paths = kept.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
  editDraft(id, { saving: readDraft(id).saving - files.length });
  addPaths(id, paths);
  if (paths.length < files.length)
    toast.error(files.length === 1 ? 'Could not add that file.' : 'Could not add all of those.');
}

/** Adds what you paste or drop. */
export function useAddFiles(id: string): (files: File[]) => void {
  const quality = useStoreSelector((state) => state.imagePasteQuality);
  return useCallback(
    (files) => {
      void addFiles(id, files, quality);
    },
    [id, quality],
  );
}
