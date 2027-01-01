import { useMemo } from 'react';
import { ownChats, type SessionSummary } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { isChatHidden } from '../../lib/chatMetadata';
import { chatsByTeammate } from './sessionIndex';
import { isAutomationRun } from './teammateNews';
import { sameChats } from './useStanding';

/** A teammate's chats, without those the user archived or deleted. */
export function useTeammateChats(teammateId: string): {
  /** The conversation on its page, oldest chat first. */
  own: SessionSummary[];
  /** The runs of its automations, oldest first. */
  runs: SessionSummary[];
  /** All it did elsewhere, and the chats it started for that, newest first. */
  work: SessionSummary[];
} {
  const chats = useStoreSelector(
    ({ sessions, chatMetadata }) =>
      chatsByTeammate(sessions, teammateId).filter(
        (chat) => !isChatHidden(chatMetadata[chat.appSessionId]),
      ),
    sameChats,
  );
  return useMemo(
    () => ({
      own: ownChats(chats, teammateId),
      runs: chats.filter(isAutomationRun).sort((one, other) => one.createdAt - other.createdAt),
      work: chats
        .filter((chat) => !chat.teammate?.own && !isAutomationRun(chat))
        .sort((one, other) => other.createdAt - one.createdAt),
    }),
    [chats, teammateId],
  );
}
