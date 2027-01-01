import { ChevronRight } from '@droidex/icons';
import { BOT_ASKER, type SessionTeammate, type Teammate } from '@droidex/protocol';
import { comeFromBot, useTeammates } from '../../../features/teammates/client';
import { TeammateFace } from '../../../features/teammates/TeammateFace';
import { RunsOn, StopTeammate } from '../../../features/teammates/TeammateLine';
import { useReadAnswer } from '../../../features/teammates/useRead';
import { MOOD, useStanding } from '../../../features/teammates/useStanding';
import { useTeammateChats } from '../../../features/teammates/useTeammateChats';
import { useStoreDispatch, useStoreSelector } from '../../../hooks/useStore';
import { closeBotChat } from '../botChatOpen';
import { BubbleShell } from './BotBubble';
import { DoingBubble } from './DoingBubble';
import { stepOf } from './doing';
import type { TeammatesMessage } from './thread';

export type Speaker = Pick<SessionTeammate, 'id' | 'name' | 'look'>;

/** It with its face and name of now, or as it was when it wrote for one that is gone. */
function useSpeaker(teammate: Speaker): Speaker & Partial<Teammate> {
  return useTeammates((all) => all.teammates).find(({ id }) => id === teammate.id) ?? teammate;
}

/** Its own conversation, where it works on what you write here. */
function useItsChat(id: string) {
  return useTeammateChats(id).own.at(-1);
}

/** The teammate's page over which this chat lies. */
export function useOpenTeammate(id: string): () => void {
  const dispatch = useStoreDispatch();
  return () => {
    comeFromBot();
    dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
    closeBotChat();
  };
}

export function SpeakerFace({ speaker, atWork }: { speaker: Speaker; atWork: boolean }) {
  const { look } = useSpeaker(speaker);
  const { status } = useStanding(useItsChat(speaker.id));
  return (
    <TeammateFace look={look} size={28} mood={atWork ? (MOOD[status] ?? 'working') : 'idle'} />
  );
}

/** Over what a teammate says, as in a group chat. While it works, also what it runs on. */
export function SpeakerName({ speaker, atWork }: { speaker: Speaker; atWork: boolean }) {
  const shown = useSpeaker(speaker);
  const { id, name } = shown;
  const isGone = shown === speaker;
  const chat = useItsChat(id);
  return (
    <button
      type="button"
      disabled={isGone}
      title={isGone ? undefined : `Open ${name}`}
      onClick={useOpenTeammate(id)}
      className="flex max-w-full items-center gap-2 self-start pb-1 pl-3.5 text-caption text-muted transition-colors duration-quick ease-out enabled:hover:text-primary disabled:cursor-default"
    >
      <span className="truncate font-medium">{name}</span>
      {atWork && chat && <RunsOn chat={chat} />}
    </button>
  );
}

/** A teammate at work on a message from this chat, where its answer will come. */
export function AtWork({ speaker, first }: { speaker: Speaker; first: boolean }) {
  const chat = useItsChat(speaker.id);
  const { status } = useStanding(chat);
  const open = useOpenTeammate(speaker.id);
  const doing = useStoreSelector(({ transcripts }) =>
    chat && Object.hasOwn(transcripts, chat.appSessionId)
      ? stepOf(transcripts[chat.appSessionId])
      : undefined,
  );
  if (status === 'needs-you')
    return (
      <BubbleShell from="bot" first={first} last arriving>
        <button
          type="button"
          onClick={open}
          className="flex h-control-md items-center gap-2 px-3.5"
        >
          <span className="text-body text-warning">Needs you</span>
          <ChevronRight aria-hidden="true" className="size-icon-sm text-muted" />
        </button>
      </BubbleShell>
    );
  return (
    <div className="group flex items-center gap-1">
      {/* Until its turn begins, the last row is of the one before. */}
      <DoingBubble doing={(status === 'running' ? doing : undefined) ?? 'thinking'} first={first} />
      {chat && status === 'running' && (
        <StopTeammate name={speaker.name} chat={chat} askedBy={BOT_ASKER} />
      )}
    </div>
  );
}

/** An answer that stands here was read here. */
export function ReadHere({ message: { chat, text } }: { message: TeammatesMessage }) {
  useReadAnswer(chat, text);
  return null;
}

/** Why a teammate has no answer, which is no text of its. */
export function NoAnswer({ message }: { message: TeammatesMessage }) {
  return <p className="text-pretty px-3.5 pb-1 text-body text-secondary">{message.text}</p>;
}
