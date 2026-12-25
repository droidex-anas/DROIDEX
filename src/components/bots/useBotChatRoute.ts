import { useEffect, useLayoutEffect } from 'react';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { closeBotChat, readWelcomeCover, useBotChatOpen } from './botChatOpen';

/** The tab of what is behind the bot's chat. */
const BEHIND = '[aria-label="Tabs"] [role="tab"][aria-selected="true"]';

/**
 * Whether the bot's chat fills the main pane. Going anywhere else leaves it:
 * another view, chat, project or new chat in the app, or a press on the tab of
 * the one behind it, which changes nothing else. A sidebar row leaves it itself.
 * The shell owns this, so it holds while the chat still loads.
 * While the welcome covers all of that, nothing behind it leaves it.
 */
export function useBotChatRoute(): boolean {
  const open = useBotChatOpen();
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  // Before paint, so no row flashes as unread.
  useLayoutEffect(() => {
    if (!open) return;
    dispatch({ type: 'CHATS_COVERED', covered: true, at: Date.now() });
    return () => {
      dispatch({ type: 'CHATS_COVERED', covered: false, at: Date.now() });
    };
  }, [open, dispatch]);
  useEffect(() => {
    if (!open) return;
    const where = () => {
      const state = store.getState();
      return [state.mainView, state.activeAppSessionId, state.activeProjectId, state.draftChat];
    };
    let start = where();
    const unsubscribe = store.subscribe(() => {
      if (readWelcomeCover()) start = where();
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
