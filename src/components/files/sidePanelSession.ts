import type { AppState } from '../../hooks/useStore';
import { isEmbedded } from '../../lib/embed';

/** The chat whose side panel can show something opened now, or null where there is none in sight. */
export function sidePanelSession({
  mainView,
  chatsCovered,
  activeAppSessionId,
}: Pick<AppState, 'mainView' | 'chatsCovered' | 'activeAppSessionId'>): string | null {
  return mainView === 'session' && !chatsCovered && !isEmbedded() ? activeAppSessionId : null;
}
