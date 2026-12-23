import { useEffect } from 'react';
import { useStoreApi } from '../../hooks/useStore';
import { closeBotChat, useBotChatOpen } from './botChatOpen';
import { useBotMet } from './chat/chatStore';

// The bot is a preview until its runtime lands: on in dev and in review builds
// (VITE_BOT_GALLERY=1), off in releases.
export const BOT_PREVIEW_ENABLED = import.meta.env.DEV || import.meta.env.VITE_BOT_GALLERY === '1';

/**
 * Whether the bot's chat fills the main pane. Going anywhere else leaves it:
 * another view, chat or project changing in the app, or any press in the
 * sidebar outside the bot's own row (which also covers pressing the chat you
 * were already on). The shell owns this, so it holds while the chat still loads.
 * The welcome covers all of that, so nothing behind it leaves it.
 */
export function useBotChatRoute(): boolean {
  const open = useBotChatOpen();
  const met = useBotMet();
  const store = useStoreApi();
  useEffect(() => {
    if (!open || !met) return;
    const where = () => {
      const state = store.getState();
      return [
        state.mainView,
        state.activeAppSessionId,
        state.activeProjectId,
        state.draftChat !== null,
      ];
    };
    const start = where();
    const unsubscribe = store.subscribe(() => {
      if (where().some((value, index) => value !== start[index])) closeBotChat();
    });
    const onSidebarPress = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest('[data-testid="left-navigation"] button');
      if (control && !control.closest('[data-bot-row]')) closeBotChat();
    };
    document.addEventListener('click', onSidebarPress, true);
    return () => {
      unsubscribe();
      document.removeEventListener('click', onSidebarPress, true);
    };
  }, [open, met, store]);
  return open;
}
