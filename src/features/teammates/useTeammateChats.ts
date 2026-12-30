import { useMemo } from 'react';
import { ownChats, type SessionSummary } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { isChatHidden } from '../../lib/chatMetadata';

const JOBS_SHOWN = 5;

/** A teammate's chats, without those the user archived or deleted. */
export function useTeammateChats(teammateId: string): {
  /** The conversation on its page, oldest chat first. */
  own: SessionSummary[];
  /** The latest it did for other chats, oldest first. */
  jobs: SessionSummary[];
} {
  const chats = useStoreSelector(
    ({ sessions, chatMetadata }) =>
      Object.values(sessions).filter(
        ({ appSessionId, teammate }) =>
          teammate?.id === teammateId && !isChatHidden(chatMetadata[appSessionId]),
      ),
    (left, right) =>
      left.length === right.length && left.every((chat, index) => chat === right[index]),
  );
  return useMemo(
    () => ({
      own: ownChats(chats, teammateId),
      jobs: chats
        .filter(({ teammate }) => !teammate?.own)
        .sort((one, other) => one.createdAt - other.createdAt)
        .slice(-JOBS_SHOWN),
    }),
    [chats, teammateId],
  );
}
