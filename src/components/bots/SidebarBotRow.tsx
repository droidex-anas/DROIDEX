import type { ReactNode } from 'react';
import { CountBadge } from '../ui/Badge';
import { cn } from '../ui/cn';
import { Row } from '../ui/Row';
import { BotAvatar } from './BotAvatar';
import { openBotChat, useBotChatOpen } from './botChatOpen';
import { reactBot } from './botReactions';
import { BOT_ID, useBotChat } from './chat/chatStore';

/**
 * The bot's own row, right under New chat: its live face, its name, and the
 * one cue that matters (new to meet, how many texts you haven't read, or that
 * it is still waiting on your answer).
 */
export function SidebarBotRow() {
  const chat = useBotChat();
  const open = useBotChatOpen();
  const unread = chat.unread > 0;

  let meta: ReactNode;
  if (chat.facts.stage === 'asleep') meta = 'New';
  else if (unread) {
    meta = (
      <CountBadge size="sm" tone="active">
        {chat.unread}
      </CountBadge>
    );
  } else if (chat.waitingOnYou && !open) meta = <span className="text-warning">Waiting</span>;

  return (
    <Row
      data-bot-row
      icon={
        <BotAvatar
          look={chat.look}
          mood={chat.mood}
          size={18}
          botId={BOT_ID}
          talking={chat.typing}
        />
      }
      label={chat.name}
      labelClassName={cn(unread && 'text-body-strong')}
      meta={meta}
      active={open}
      onClick={() => {
        reactBot(BOT_ID, { kind: 'greet' });
        openBotChat();
      }}
    />
  );
}
