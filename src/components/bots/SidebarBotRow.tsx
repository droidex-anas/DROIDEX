import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import type { BotMood } from '@droidex/protocol';
import { CountBadge } from '../ui/Badge';
import { cn } from '../ui/cn';
import { Row } from '../ui/Row';
import { openBotChat, useBotChatOpen } from './botChatOpen';
import { reactBot } from './botReactions';
import { MOOD_LABEL } from './moodLabels';
import { MoodMark } from './kit/MoodMark';
import { useBotStatus } from './botStatus';
import { BOT_ID } from './chat/botUi';
import { recallBot } from './lastKnown';

recallBot();

// Its pictures stay out of what the app loads first.
const BotAvatar = lazy(() =>
  import('./BotAvatar').then((module) => ({ default: module.BotAvatar })),
);

/** Larger than the icons around it, over a slot of their size, so its name lines up with theirs. */
const FACE_PX = 24;

/** Moods that can last for hours. */
const LASTING = new Set<BotMood>(['waiting', 'needs_you', 'stuck', 'done', 'asleep']);
/** Every loop of these moods ends here, back in the pose it rests in. */
const ACTS_MS = 6000;
const RESTS_MS = 18_000;

/**
 * Whether its face moves now. The row is on screen all day and every frame
 * paints it again, so a lasting mood acts for a moment and then rests.
 */
function useActs(mood: BotMood): boolean {
  const [acts, setActs] = useState(true);
  useEffect(() => {
    setActs(true);
  }, [mood]);
  useEffect(() => {
    if (!LASTING.has(mood)) return;
    const timer = setTimeout(
      () => {
        setActs(!acts);
      },
      acts ? ACTS_MS : RESTS_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [mood, acts]);
  return acts && LASTING.has(mood);
}

/**
 * The bot's own row, right under New chat: its face, its name, and one cue (a dot until you meet, how many texts you haven't
 * read, or what it is up to).
 */
export function SidebarBotRow({ onOpen }: { onOpen?: () => void }) {
  const chat = useBotStatus();
  const open = useBotChatOpen();
  const acts = useActs(chat.mood);
  const unread = chat.unread > 0 && !open;

  let meta: ReactNode;
  if (!chat.met) meta = <span className="block size-1.5 rounded-full bg-link" />;
  else if (unread) {
    meta = (
      <CountBadge size="sm" tone="new">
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
      data-acts={acts || undefined}
      icon={
        <Suspense fallback={null}>
          <BotAvatar look={chat.look} mood={chat.mood} size={FACE_PX} botId={BOT_ID} />
        </Suspense>
      }
      label={chat.name}
      labelClassName={cn(unread && 'text-body-strong')}
      aria-label={label}
      meta={meta}
      active={open}
      onClick={() => {
        reactBot(BOT_ID, { kind: 'greet' });
        openBotChat();
        onOpen?.();
      }}
    />
  );
}
