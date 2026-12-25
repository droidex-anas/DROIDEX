import type { AppState } from '../../hooks/useStore';
import { isEmbedded } from '../../lib/embed';

/** The chat whose side panel can show something opened now, or null where there is none. */
export function sidePanelSession(
  state: Pick<AppState, 'mainView' | 'activeAppSessionId'>,
): string | null {
  return state.mainView === 'session' && !isEmbedded() ? state.activeAppSessionId : null;
}
