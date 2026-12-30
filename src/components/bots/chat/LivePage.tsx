import { useMemo } from 'react';
import { BrowserScreen } from '../../agent-screen/BrowserScreen';
import { BrowserCard } from '../kit/BrowserCards';
import { drawsPages, openPageWindow, showPage, useBotUi } from './botUi';
import { handBackPage, takePage, useChatPage } from './pageControl';

/** The page the bot went to since the window opened, for as long as it is open. */
export function useOpenPage(chat: string | undefined): { chat: string; since: number } | null {
  const since = useBotUi().browsing?.since;
  const isOpen = useChatPage(chat) !== undefined;
  return useMemo(
    () => (chat && isOpen && since !== undefined ? { chat, since } : null),
    [chat, isOpen, since],
  );
}

/** Its page in the chat: live while it works there, and as it left it after. */
export function LivePage({ chat }: { chat: string }) {
  const page = useChatPage(chat);
  const isAtIt = useBotUi().browsing?.live ?? false;
  if (!page) return null;
  const { userControl: isYours = false } = page;
  const live = isAtIt && !isYours;
  return (
    <BrowserCard
      url={page.url}
      state={isYours ? 'yours' : live ? 'live' : 'open'}
      page={
        drawsPages() && <BrowserScreen key={page.browserSessionId} browser={page} live={live} />
      }
      onOpen={() => {
        if (isYours) openPageWindow(chat);
        else showPage({ kind: 'browser', chat });
      }}
      onTakeControl={() => {
        takePage(chat);
      }}
      onHandBack={() => {
        handBackPage(chat);
      }}
    />
  );
}
