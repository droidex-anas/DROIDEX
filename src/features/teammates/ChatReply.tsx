import { CornerDownRight } from '@droidex/icons';
import type { SessionSummary } from '@droidex/protocol';
import { HarnessMark, OpensMark } from '../../components/bots/kit/BotCard';
import { StatusIcon } from '../../components/bots/kit/status';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { notificationSnippet } from '../../lib/finishNotifications';
import { useStanding } from './useStanding';

/** One of a teammate's chats as a reply on one line: what it is for, how it goes or what it answered. Opens it. */
export function ChatReply({ chat }: { chat: SessionSummary }) {
  const dispatch = useStoreDispatch();
  const title = useStoreSelector((state) =>
    chatDisplayTitle(chat, state.chatMetadata[chat.appSessionId]),
  );
  const { status, says } = useStanding(chat);
  return (
    <button
      type="button"
      onClick={() => {
        dispatch({ type: 'SET_ACTIVE_SESSION', id: chat.appSessionId });
      }}
      className="flex max-w-full items-center gap-2 rounded-md px-3.5 py-1 text-left text-body text-muted transition-colors duration-quick ease-out hover:bg-elevated"
    >
      <CornerDownRight aria-hidden="true" className="size-icon-sm shrink-0" />
      <HarnessMark provider={chat.provider} size={14} />
      <span className="max-w-60 shrink-0 truncate text-primary">{title}</span>
      <span className={`min-w-0 truncate ${status === 'running' ? 'shimmer-text' : ''}`}>
        {notificationSnippet(says)}
      </span>
      <StatusIcon status={status} />
      <OpensMark />
    </button>
  );
}
