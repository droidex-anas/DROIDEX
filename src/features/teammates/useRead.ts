import { useEffect } from 'react';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useReply } from './client';
import { isUnread } from './teammateNews';

/** What these chats said is on show, so their teammate does not call it new. */
export function useRead(chats: readonly string[]): void {
  const dispatch = useStoreDispatch();
  const unread = useStoreSelector((state) =>
    chats
      .filter((id) => Object.hasOwn(state.sessions, id) && isUnread(state, state.sessions[id]))
      .join(' '),
  );
  useEffect(() => {
    for (const appSessionId of unread.split(' ').filter(Boolean))
      dispatch({ type: 'PROJECT_FEED_SHOWN', appSessionId, shown: false });
  }, [unread, dispatch]);
}

/** A teammate's answer on show in the chat that asked, unless its own chat went on since. */
export function useReadAnswer(chat: string | undefined, text: string): void {
  const isLatest = useReply(chat)?.trim() === text.trim();
  useRead(chat && isLatest ? [chat] : []);
}
