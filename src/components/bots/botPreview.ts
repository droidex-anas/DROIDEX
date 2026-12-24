import { useEffect } from 'react';
import { useStoreApi } from '../../hooks/useStore';
import { closeBotChat, useBotChatOpen } from './botChatOpen';
import { readBotUi } from './chat/botUi';

// The bot's screens are in dev and in review builds (VITE_BOT_GALLERY=1), not yet
// in releases. They stay out of sight until the sidecar runs Bot (DROIDEX_BOT=1).
export const BOT_PREVIEW_ENABLED = import.meta.env.DEV || import.meta.env.VITE_BOT_GALLERY === '1';

/** The sidebar row and the tab of what is behind the bot's chat. */
const BEHIND =
  '[data-testid="left-navigation"] [aria-current], [aria-label="Tabs"] [role="tab"][aria-selected="true"]';

/**
 * Whether the bot's chat fills the main pane. Going anywhere else leaves it:
 * another view, chat, project or new chat in the app, or a press on the sidebar
 * row or the tab of the one behind it, which changes nothing else. The shell
 * owns this, so it holds while the chat still loads.
 * While the welcome covers all of that, nothing behind it leaves it.
 */
export function useBotChatRoute(): boolean {
  const open = useBotChatOpen();
  const store = useStoreApi();
  useEffect(() => {
    if (!open) return;
    const where = () => {
      const state = store.getState();
      return [state.mainView, state.activeAppSessionId, state.activeProjectId, state.draftChat];
    };
    let start = where();
    const unsubscribe = store.subscribe(() => {
      if (readBotUi().welcome) start = where();
      else if (where().some((value, index) => value !== start[index])) closeBotChat();
    });
    const onPress = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest(BEHIND)) closeBotChat();
    };
    document.addEventListener('click', onPress, true);
    return () => {
      unsubscribe();
      document.removeEventListener('click', onPress, true);
    };
  }, [open, store]);
  return open;
}
