import { useCallback, useEffect, useRef, useState } from 'react';
import { desktopApi } from '../../lib/desktop';
import { toast } from '../../lib/toast';

/** Copies the displayed image's original pixels through the platform owner. */
export async function copyImage(src: string): Promise<void> {
  const api = desktopApi();
  if (!api?.copyImage) throw new Error('Copying images needs the desktop app.');
  await api.copyImage(src);
}

/** Copy plus a short check-mark beat; failures are honest toast errors, never URL fallback. */
export function useCopyImage(src: string): { copied: boolean; copy: () => Promise<boolean> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = useCallback(async () => {
    try {
      await copyImage(src);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        setCopied(false);
      }, 1200);
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not copy the image');
      return false;
    }
  }, [src]);
  return { copied, copy };
}
