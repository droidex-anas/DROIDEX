import type { BotActivityDetail, BotSnapshot } from '@droidex/protocol';
import { useProjects } from '../../../features/projects/client';
import { useStoreSelector } from '../../../hooks/useStore';
import { BotAvatar } from '../BotAvatar';
import { lookOf, nameOf } from '../botView';
import { BotCardRow, Tile } from '../kit/BotCard';
import { StatusIcon } from '../kit/status';
import { JobPart } from './JobPart';
import { chatOf, useUserChat } from './userChat';

type FollowedChat = NonNullable<BotActivityDetail['chats']>[number];

/** The user's own chats and Projects a job depends on, to open and nothing more. */
export function JobChats({
  chats,
  snapshot,
}: {
  chats: readonly FollowedChat[];
  snapshot: BotSnapshot;
}) {
  const { projects } = useProjects();
  const anyLeft = useStoreSelector((state) =>
    chats.some(({ chat }) => chatOf(state, chat) ?? projects.some(({ id }) => id === chat)),
  );
  if (!anyLeft) return null;
  return (
    <JobPart title="Your chats">
      {chats.map(({ chat, handled }) => (
        <ChatRow key={chat} id={chat} handled={handled} snapshot={snapshot} />
      ))}
    </JobPart>
  );
}

function ChatRow({
  id,
  handled,
  snapshot,
}: {
  id: string;
  handled: FollowedChat['handled'];
  snapshot: BotSnapshot;
}) {
  const chat = useUserChat(id);
  if (!chat) return null;
  const { title, mark, about, status, standing, open } = chat;
  // Work shows as its mark alone; anything else says so in words too.
  const working = status === 'running';
  return (
    <BotCardRow
      leading={
        <span className="relative flex shrink-0">
          <Tile>{mark}</Tile>
          {handled && <RunByBot snapshot={snapshot} />}
        </span>
      }
      title={title}
      detail={working ? about : `${about} · ${standing}`}
      trailing={status && <StatusIcon status={status} labelled={!working} />}
      onOpen={open}
    />
  );
}

/** The bot's face on the corner of a chat the user handed to it. */
function RunByBot({ snapshot }: { snapshot: BotSnapshot }) {
  const label = `You handed this to ${nameOf(snapshot)}`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="bot-sticker absolute -bottom-1.5 -right-2 flex"
    >
      <BotAvatar look={lookOf(snapshot)} mood="idle" size={18} badge={false} />
    </span>
  );
}
