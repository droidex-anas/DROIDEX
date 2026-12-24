import { useEffect } from 'react';
import { useStoreApi } from '../../hooks/useStore';
import { closeBotChat, useBotChatOpen } from './botChatOpen';
import { useBotStatus } from './botStatus';

// The bot's screens are in dev and in review builds (VITE_BOT_GALLERY=1), not yet
// in releases. They stay out of sight until the sidecar runs Bot (DROIDEX_BOT=1).
export const BOT_PREVIEW_ENABLED = import.meta.env.DEV || import.meta.env.VITE_BOT_GALLERY === '1';

/**
 * Whether the bot's chat fills the main pane. Going anywhere else leaves it:
 * another view, chat, project or new chat in the app, or a press on the row in
 * the sidebar for the one behind it, which changes nothing else. The shell owns
 * this, so it holds while the chat still loads.
 * The welcome covers all of that, so nothing behind it leaves it.
 */
export function useBotChatRoute(): boolean {
  const open = useBotChatOpen();
  const { met } = useBotStatus();
  const store = useStoreApi();
  useEffect(() => {
    if (!open || !met) return;
    const where = () => {
      const state = store.getState();
      return [state.mainView, state.activeAppSessionId, state.activeProjectId, state.draftChat];
    };
    const start = where();
    const unsubscribe = store.subscribe(() => {
      if (where().some((value, index) => value !== start[index])) closeBotChat();
    });
    const onSidebarPress = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest('[data-testid="left-navigation"] [aria-current]')) closeBotChat();
    };
    document.addEventListener('click', onSidebarPress, true);
    return () => {
      unsubscribe();
      document.removeEventListener('click', onSidebarPress, true);
    };
  }, [open, met, store]);
  return open;
}
