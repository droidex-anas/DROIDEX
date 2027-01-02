import type { BotMood, SessionSummary } from '@droidex/protocol';
import type { BotStatus } from '../../components/bots/kit/status';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { digestTranscriptMemo } from '../../lib/activityDigest';
import { sessionAttention } from '../../lib/sessionAttention';
import { sessionIsLive } from '../../lib/sessions';
import { useReply } from './client';
import { helpersOf } from './sessionIndex';

const NO_HELPERS: readonly SessionSummary[] = [];

const SAYS: Partial<Record<BotStatus, string>> = {
  running: 'Working…',
  'needs-you': 'Needs you',
  failed: 'Didn’t finish',
  stopped: 'Stopped',
};

export const MOOD: Partial<Record<BotStatus, BotMood>> = {
  running: 'working',
  'needs-you': 'needs_you',
  failed: 'stuck',
};

/** An answer is on its way for a few seconds once the teammate rests, and so is the news of a longer job of its own. */
export const ANSWER_COMES_MS = 6_000;

interface Standing {
  status: BotStatus;
  /** What it is doing, or its answer once it is done, empty until that is known. */
  says: string;
}

/** How one of a teammate's chats goes. It is still at work while a chat it waits for is. */
export function useStanding(chat: SessionSummary | undefined): Standing {
  const helpers = useStoreSelector(
    ({ sessions }) => (chat?.teammate ? helpersOf(sessions, chat.appSessionId) : NO_HELPERS),
    sameChats,
  );
  const own = useStoreSelector((state) => (chat ? statusOf(chat, state) : 'stopped'));
  const doing = useStoreSelector(({ transcripts }) =>
    chat && Object.hasOwn(transcripts, chat.appSessionId)
      ? digestTranscriptMemo(transcripts[chat.appSessionId])?.activity
      : undefined,
  );
  // Asked for before it has answered, it would be told that there is no answer.
  const reply = useReply(own === 'done' ? chat?.appSessionId : undefined);
  // Its answer waits only for those that report to it.
  const helper = helpers.find(
    (other) => other.startedBy?.by === 'chat' && other.startedBy.reportBack && sessionIsLive(other),
  );
  if (own === 'done' && chat && helper) return { status: 'running', says: waitsFor(helper, chat) };
  if (own === 'done' && reply === '') return { status: 'stopped', says: 'Stopped' };
  let words = own === 'running' ? doing : undefined;
  if (own === 'done') words = reply;
  return { status: own, says: words ?? SAYS[own] ?? '' };
}

/** Its longer work runs in a chat of its own, which is still itself at work. */
const waitsFor = (helper: SessionSummary, chat: SessionSummary) =>
  helper.teammate && helper.teammate.id === chat.teammate?.id
    ? `Working on ${helper.title}`
    : `Waiting for ${helper.title}`;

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
  return chat.stopped || chat.interruptReason ? 'stopped' : 'done';
}
