import { useCallback, useEffect, useRef, useState } from 'react';
import { bot } from '../../features/bot/bot';
import { isChatSeen, openChat } from '../../hooks/useFinishNotifications';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { TeammateFace } from '../../features/teammates/TeammateFace';
import { notify } from '../../lib/desktop';
import { isAppInForeground } from '../../lib/appFocus';
import { loadFinishNotificationSettings, noticePlace } from '../../lib/finishNotifications';
import { dismissChatCards, pushChatCard } from '../../lib/toast';
import { BotAvatar } from './BotAvatar';
import { BOT_CHAT } from './botChatOpen';
import { newsSince } from './botNews';
import { readBotStatus, useBotStatus } from './botStatus';
import { BOT_ID } from './chat/botUi';
import { isOpen } from './chat/doing';
import { facePicture } from './facePicture';

/** Past 48px the avatar takes the large pictures, which a notification has no use for. */
const DRAWN_AT_PX = 48;

/**
 * Tells you what the bot says, asks or runs into while its chat is not on
 * screen, by the same settings as every other chat: a card in the window, or a
 * notification while the window is in the background.
 */
export function BotNewsTeller({ cards }: { cards: boolean }) {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  const { look } = useBotStatus();
  const picture = useRef<string>(undefined);
  const [drawnLook, setDrawnLook] = useState<typeof look | null>(null);
  const keepPicture = useCallback(
    async (drawing: SVGSVGElement) => {
      // Without one a notification shows the app's icon, as every other does.
      picture.current = await facePicture(drawing).catch(() => undefined);
      setDrawnLook(look);
    },
    [look],
  );

  useEffect(() => {
    let heard = bot.getState();
    return bot.subscribe(() => {
      const before = heard;
      heard = bot.getState();
      if (!heard.snapshot?.decisions.some(isOpen))
        dismissChatCards((card) => card.appSessionId === BOT_CHAT && card.status !== undefined);
      const news = newsSince(before, heard);
      if (!news) return;
      const settings = loadFinishNotificationSettings();
      const place = noticePlace(
        settings,
        isChatSeen(store.getState(), BOT_CHAT),
        isAppInForeground(),
      );
      const { from } = news;
      const name = from?.name ?? readBotStatus().name;
      if (place === 'card') {
        if (!cards) return;
        pushChatCard(name, {
          appSessionId: BOT_CHAT,
          from: { face: from ? <TeammateFace look={from.look} size={40} /> : <Face /> },
          body: news.body,
          ...(news.needsYou ? { status: 'input' as const } : {}),
          open: () => {
            openChat(store.getState(), dispatch, BOT_CHAT);
          },
        });
      } else if (place === 'banner') {
        notify(name, news.body, {
          silent: !settings.playSound,
          appSessionId: BOT_CHAT,
          picture: from ? undefined : picture.current,
        }).catch(() => undefined);
      }
    });
  }, [dispatch, store, cards]);

  if (drawnLook === look) return null;
  // On the page only until it is drawn, as a notification takes a picture.
  return (
    <span className="pointer-events-none fixed left-0 top-0 opacity-0" aria-hidden="true">
      <BotAvatar
        look={look}
        mood="idle"
        size={DRAWN_AT_PX}
        followPointer={false}
        onDrawn={keepPicture}
      />
    </span>
  );
}

/** As it is now, not as it was when the card came up. */
function Face() {
  const { look, mood } = useBotStatus();
  return (
    <span className="mt-1 flex">
      <BotAvatar look={look} mood={mood} size={40} botId={BOT_ID} cutout="var(--raised)" />
    </span>
  );
}
