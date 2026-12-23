import { useCallback } from 'react';
import { AppWindow } from '@droidex/icons';
import { macAppIcon } from '../lib/desktop';
import { AppIcon } from './AppIcon';

/** A Mac app's own icon, found by its bundle ID or, where that is not known, its name. */
export function MacAppIcon({
  app: { bundleId, name },
  size,
}: {
  app: { bundleId?: string; name: string };
  size?: number;
}) {
  const read = useCallback(() => macAppIcon({ bundleId, name }), [bundleId, name]);
  return <AppIcon id={bundleId ?? name} read={read} fallback={AppWindow} size={size} />;
}
