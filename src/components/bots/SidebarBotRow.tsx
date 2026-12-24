import type { ReactNode } from 'react';
import { CountBadge } from '../ui/Badge';
import { cn } from '../ui/cn';
import { Row } from '../ui/Row';
import { openBotChat, useBotChatOpen } from './botChatOpen';
import { BotGlyph } from './BotGlyph';
import { reactBot } from './botReactions';
import { MOOD_LABEL } from './moodLabels';
import { MoodMark } from './kit/MoodMark';
import { useBotStatus } from './botStatus';
import { BOT_ID } from './chat/botUi';

/**
 * The bot's own row, right under New chat: its face as an icon that shows how it
 * is doing, its name, and one cue (a dot until you meet, how many texts you haven't
 * read, or what it is up to).
 */
export function SidebarBotRow() {
  const chat = useBotStatus();
  const open = useBotChatOpen();
  const unread = chat.unread > 0;
  if (!chat.on) return null;

  let meta: ReactNode;
  if (!chat.met) meta = <span className="block size-2 rounded-full bg-presence-blue" />;
  else if (unread) {
    meta = (
      <CountBadge size="sm" tone="unread">
        {chat.unread}
      </CountBadge>
    );
  } else meta = <MoodMark mood={chat.mood} />;

  const label = [
    chat.name,
    chat.met ? MOOD_LABEL[chat.mood] : 'new',
    unread && `${String(chat.unread)} unread`,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <Row
      data-bot-row
      icon={<BotGlyph look={chat.look} mood={chat.mood} />}
      label={chat.name}
      labelClassName={cn(unread && 'text-body-strong')}
      aria-label={label}
      meta={meta}
      active={open}
      onClick={() => {
        reactBot(BOT_ID, { kind: 'greet' });
        openBotChat();
      }}
    />
  );
}
