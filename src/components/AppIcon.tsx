import { useEffect, useRef, useState } from 'react';
import type { IconComponent } from '@droidex/icons';
import { useVisibleOnce } from '../hooks/useVisibleOnce';

// Installed applications' own icons, each read once and kept for the life of
// the window so reopening a menu never flickers.
const icons = new Map<string, string>();
const pending = new Map<string, Promise<void>>();

function loadIcon(id: string, read: () => Promise<string | null>): Promise<void> {
  let request = pending.get(id);
  if (!request) {
    // Only a real icon is kept; a failed read is asked again next time, as the
    // main process does, instead of pinning the fallback glyph.
    request = read().then((icon) => {
      if (icon) icons.set(id, icon);
      else pending.delete(id);
    });
    pending.set(id, request);
  }
  return request;
}

/** An installed app's real icon, or a neutral glyph where it cannot be read. */
export function AppIcon({
  id,
  read,
  fallback: Fallback,
  size = 16,
}: {
  id: string;
  /** Must keep its identity between renders. */
  read: () => Promise<string | null>;
  fallback: IconComponent;
  size?: number;
}) {
  const [, setLoadedId] = useState('');
  const host = useRef<HTMLSpanElement>(null);
  // Reading an icon takes the main process some work, and a long list shows few.
  const isVisible = useVisibleOnce(host);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    void loadIcon(id, read).then(() => {
      if (!cancelled) setLoadedId(id);
    });
    return () => {
      cancelled = true;
    };
  }, [id, read, isVisible]);

  const icon = icons.get(id);
  return (
    <span ref={host} className="flex shrink-0">
      {icon ? (
        <img src={icon} width={size} height={size} alt="" />
      ) : (
        <Fallback size={size} className="text-muted" aria-hidden />
      )}
    </span>
  );
}
