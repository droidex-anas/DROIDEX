import { chatStarter, type SessionSummary } from '@droidex/protocol';
import type { BotStatus } from '../../components/bots/kit/status';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { digestTranscriptMemo } from '../../lib/activityDigest';
import { sessionAttention } from '../../lib/sessionAttention';
import { sessionIsLive } from '../../lib/sessions';
import { useReply } from './client';

const SAYS: Partial<Record<BotStatus, string>> = {
  running: 'Working…',
  'needs-you': 'Needs you',
  failed: 'Failed before it finished.',
  stopped: 'Stopped',
};

interface Standing {
  status: BotStatus;
  /** What it is doing, or its answer once it is done. */
  says: string;
  /** The chats it started for this one. */
  helpers: SessionSummary[];
}

/** How one of a teammate's chats goes. It is still at work while a chat it waits for is. */
export function useStanding(chat: SessionSummary | undefined): Standing {
  const helpers = useStoreSelector(
    ({ sessions }) =>
      chat?.teammate
        ? Object.values(sessions).filter((other) => chatStarter(other) === chat.appSessionId)
        : [],
    sameChats,
  );
  const own = useStoreSelector((state) => (chat ? statusOf(chat, state) : 'stopped'));
  const doing = useStoreSelector(({ transcripts }) =>
    chat && Object.hasOwn(transcripts, chat.appSessionId)
      ? digestTranscriptMemo(transcripts[chat.appSessionId])?.activity
      : undefined,
  );
  const reply = useReply(chat?.appSessionId);
  // Its answer waits only for those that report to it.
  const helper = helpers.find(
    (other) => other.startedBy?.by === 'chat' && other.startedBy.reportBack && sessionIsLive(other),
  );
  if (own === 'done' && helper)
    return { status: 'running', says: `Waiting for ${helper.title}`, helpers };
  if (own === 'done' && reply === '') return { status: 'stopped', says: 'No answer', helpers };
  let words = own === 'running' ? doing : undefined;
  if (own === 'done') words = reply;
  return { status: own, says: words ?? SAYS[own] ?? 'Done', helpers };
}

export function sameChats(left: readonly SessionSummary[], right: readonly SessionSummary[]) {
  return left.length === right.length && left.every((chat, index) => chat === right[index]);
}

function statusOf(chat: SessionSummary, state: AppState): BotStatus {
  const live = sessionIsLive(chat);
  const { pendingPermissions, pendingQuestions, pendingSecrets } = state;
  if (
    sessionAttention(chat.appSessionId, pendingPermissions, pendingQuestions, pendingSecrets, live)
  )
    return 'needs-you';
  if (live) return 'running';
  if (chat.phase === 'failed') return 'failed';
  return chat.interruptReason ? 'stopped' : 'done';
}
