import { useIsPresent } from 'framer-motion';
import { useStoreSelector } from '../../../hooks/useStore';
import { useEscapeLayer } from '../../ui/useEscapeLayer';

/**
 * Escape closes a layer of the bot's chat while that layer is on top: never
 * from under Settings, which listens for Escape on its own, and not while the
 * layer is already on its way out.
 */
export function useBotEscape(close: () => void, active = true): void {
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  const present = useIsPresent();
  useEscapeLayer(active && present && !settingsOpen, close);
}
