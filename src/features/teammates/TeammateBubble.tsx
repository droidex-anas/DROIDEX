import type { ComponentProps } from 'react';
import { openBotChat } from '../../components/bots/botChatOpen';
import { BubbleShell } from '../../components/bots/chat/BotBubble';
import { HarnessMark } from '../../components/bots/kit/BotCard';
import { BotText, SentText } from '../../components/transcript/BotText';
import type { MessageBubbleView } from '../../components/transcript/messageBubble';
import { TaggedWords } from '../../components/transcript/TeammateMention';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';
import { useShownTeammate, useShownWork, useTeammates } from './client';
import { TeammateFace } from './TeammateFace';
import { useReadAnswer } from './useRead';

/** A text as in Bot's chat. The teammate's face stands beside its own, in the column's margin. */
export function TeammateBubble(props: ComponentProps<MessageBubbleView>) {
  const teammate = useShownTeammate();
  const work = useShownWork();
  const look = teammate?.look ?? work?.teammate?.look;
  const names = useTeammates((all) => all.teammates).map(({ name }) => name);
  if (props.from === 'users-bot') return <BotText text={props.children} onOpen={openBotChat} />;
  if (props.from === 'chat')
    return <ChatText chat={props.chat} name={props.name} text={props.children} />;
  const { from, children } = props;
  return (
    <div className="relative w-fit min-w-0 max-w-full">
      {from === 'bot' && look && (
        <span className="absolute -left-10 bottom-px">
          <TeammateFace look={look} size={28} />
        </span>
      )}
      <BubbleShell from={from} first last arriving={false} className="bot-prose px-3.5 py-2">
        {typeof children === 'string' ? (
          <TaggedWords text={children} teammates={names} />
        ) : (
          children
        )}
      </BubbleShell>
    </div>
  );
}

/** What the agent of another chat wrote. The name opens that chat. */
function ChatText({ chat, name, text }: { chat: string; name: string; text: string }) {
  const dispatch = useStoreDispatch();
  const sender = useStoreSelector(({ sessions }) =>
    Object.hasOwn(sessions, chat) ? sessions[chat] : undefined,
  );
  const title = useStoreSelector(
    ({ chatMetadata }) => sender && chatDisplayTitle(sender, chatMetadata[chat]),
  );
  useReadAnswer(sender?.teammate && chat, text);
  return (
    <SentText
      face={
        sender?.teammate ? (
          <TeammateFace look={sender.teammate.look} size={28} />
        ) : (
          <span className="flex size-control-sm shrink-0 items-center justify-center">
            {sender && <HarnessMark provider={sender.provider} size={20} />}
          </span>
        )
      }
      name={
        sender?.teammate?.name ??
        title ??
        name.replace(/^(?:Message from|Report from|Started by) /, '')
      }
      text={text}
      onOpen={
        // Bot's own chats never open as one of the user's.
        sender && sender.sessionPurpose !== 'bot'
          ? () => {
              dispatch({ type: 'SET_ACTIVE_SESSION', id: chat });
            }
          : undefined
      }
    />
  );
}
