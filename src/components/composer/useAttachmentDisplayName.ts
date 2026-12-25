import { useEffect, useState } from 'react';
import {
  attachmentDisplayName,
  fileKindInfo,
  isDurableAttachmentPath,
  pictureName,
} from '../../lib/fileKind';
import { desktopApi } from '../../lib/desktop';
import type { OpenedImage } from '../../lib/openedFiles';

const metadataCache = new Map<string, string | null>();

// The name a file had when it was attached, once read back for a saved copy.
function useOriginalName(path: string, explicit?: string): string | null | undefined {
  const objectBacked = isDurableAttachmentPath(path);
  const [stored, setStored] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    setStored(undefined);
    if (!objectBacked || explicit) return;
    const cached = metadataCache.get(path);
    if (cached !== undefined) {
      setStored(cached);
      return;
    }
    const api = desktopApi();
    if (!api?.attachmentMetadata) return;
    let active = true;
    void api
      .attachmentMetadata(path)
      .then((metadata) => {
        const resolved = metadata?.name ?? null;
        metadataCache.set(path, resolved);
        if (active) setStored(resolved);
      })
      .catch(() => {
        if (active) setStored(null);
      });
    return () => {
      active = false;
    };
  }, [explicit, objectBacked, path]);
  return stored;
}

export function useAttachmentDisplayName(path: string, explicit?: string): string {
  const original = useOriginalName(path, explicit);
  if (explicit) return explicit;
  if (original) return original;
  const fallback = attachmentDisplayName(path);
  // A saved copy whose name is gone is named by its hash, which says nothing.
  return /^[0-9a-f]{64}\./.test(fallback) ? `${fileKindInfo(fallback).label} attachment` : fallback;
}

/** What to call a picture, or undefined when it never had a name of its own. */
export function usePictureName(path: string): string | undefined {
  return useOriginalName(path) ?? pictureName(path);
}

/** What to call an opened picture: its author's words, else its file's name. */
export function useOpenedImageName({ label, reference }: OpenedImage): string {
  const name = usePictureName(reference);
  return label ?? name ?? 'Image';
}
