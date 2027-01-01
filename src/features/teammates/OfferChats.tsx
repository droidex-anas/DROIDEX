import { useState } from 'react';
import type { BotHomeMessage } from '@droidex/protocol';
import { dayName } from '../../components/bots/chat/chatTime';
import { useUserChat } from '../../components/bots/chat/userChat';
import { BotCardRow } from '../../components/bots/kit/BotCard';
import { StepText } from '../../components/bots/kit/StepText';
import { Collapse, FoldChevron } from '../../components/ui/Collapse';

export type SeenIn = Extract<BotHomeMessage, { kind: 'proposal' }>['chats'][number];

/** More rows than this fold away, unless only one would. */
const CHATS_SHOWN = 3;

/** The user's chats the need for it showed in, which are read next. */
export function OfferChats({ chats, reading }: { chats: readonly SeenIn[]; reading: boolean }) {
  const [all, setAll] = useState(false);
  if (chats.length === 0) return null;
  const shown = chats.length === CHATS_SHOWN + 1 ? chats.length : CHATS_SHOWN;
  const more = chats.slice(shown);
  const seen =
    chats.length === 1 ? 'Where I saw it' : `Where I saw it, ${String(chats.length)} chats`;
  return (
    <div className="pt-1.5">
      <StepText
        text={reading ? 'Reading how you work' : seen}
        live={reading}
        className="px-5 pb-1 text-body text-muted"
      />
      {chats.slice(0, shown).map((chat) => (
        <SeenInChat key={chat.id} chat={chat} />
      ))}
      {more.length > 0 && (
        <>
          <Collapse open={all}>
            {more.map((chat) => (
              <SeenInChat key={chat.id} chat={chat} />
            ))}
          </Collapse>
          <div className="px-2">
            <button
              type="button"
              aria-expanded={all}
              onClick={() => {
                setAll(!all);
              }}
              className="group flex h-control-md items-center gap-2 rounded-lg px-3 text-body text-muted transition-colors duration-quick ease-out hover:bg-elevated hover:text-secondary"
            >
              {all ? 'Fewer' : `${String(more.length)} more`}
              <FoldChevron open={all} />
            </button>
          </div>
        </>
      )}
      <Collapse open={!reading}>
        <p className="text-pretty px-5 pt-1.5 text-caption text-muted">
          I read {chats.length === 1 ? 'it' : 'these'} first, to learn how you like this done.
        </p>
      </Collapse>
    </div>
  );
}

/** One that was deleted since keeps its line and opens nothing. */
function SeenInChat({ chat: { id, title, at } }: { chat: SeenIn }) {
  const chat = useUserChat(id);
  return (
    <BotCardRow
      leading={null}
      title={chat?.title ?? title}
      muted={!chat}
      trailing={<span className="shrink-0 text-caption text-muted">{dayName(at)}</span>}
      onOpen={chat?.open}
    />
  );
}
