import { useEffect, useState } from 'react';
import { attachmentDisplayName, fileKindInfo, isDurableAttachmentPath } from '../../lib/fileKind';
import { desktopApi } from '../../lib/desktop';

const metadataCache = new Map<string, string | null>();

export function useAttachmentDisplayName(path: string, explicit?: string): string {
  const fallback = attachmentDisplayName(path);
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
  if (explicit) return explicit;
  if (stored) return stored;
  if (objectBacked) {
    const info = fileKindInfo(fallback);
    return `${info.label} attachment`;
  }
  return fallback;
}
