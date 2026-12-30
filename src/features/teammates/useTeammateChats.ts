import { useMemo } from 'react';
import { ownChats, teammateOf, type SessionSummary } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { isChatHidden } from '../../lib/chatMetadata';
import { sameChats } from './useStanding';

const JOBS_SHOWN = 5;

/** A teammate's chats, without those the user archived or deleted. */
export function useTeammateChats(teammateId: string): {
  /** The conversation on its page, oldest chat first. */
  own: SessionSummary[];
  /** The latest it did for other chats, oldest first. */
  jobs: SessionSummary[];
  /** All it did for other chats and the chats it started, newest first. */
  work: SessionSummary[];
} {
  const chats = useStoreSelector(
    ({ sessions, chatMetadata }) =>
      Object.values(sessions).filter(
        (chat) => teammateOf(chat) === teammateId && !isChatHidden(chatMetadata[chat.appSessionId]),
      ),
    sameChats,
  );
  return useMemo(() => {
    const work = chats
      .filter(({ teammate }) => !teammate?.own)
      .sort((one, other) => other.createdAt - one.createdAt);
    return {
      own: ownChats(chats, teammateId),
      jobs: work
        .filter(({ teammate }) => teammate)
        .slice(0, JOBS_SHOWN)
        .reverse(),
      work,
    };
  }, [chats, teammateId]);
}
