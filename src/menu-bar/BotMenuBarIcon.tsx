import { useEffect, useRef } from 'react';
import type { BotMood } from '@droidex/protocol';
import { BotGlyph } from '../components/bots/BotGlyph';
import { useBotStatus, type BotStatus } from '../components/bots/botStatus';
import { MOOD_LABEL } from '../components/bots/moodLabels';
import type { MenuBarApi } from '../lib/desktopContract';
import { botIcon } from './botIcon';

/** Keeps the bot's item in the menu bar as the bot is now: its face, its name and how it is doing. */
export type IconStatus = Pick<BotStatus, 'name' | 'look' | 'mood' | 'unread'>;

export function BotMenuBarIcon({
  api,
  initial,
}: {
  api: Pick<MenuBarApi, 'setBot'>;
  initial?: IconStatus;
}) {
  const live = useBotStatus();
  const { name, look, mood, unread } = initial ?? live;
  const drawing = useRef<HTMLSpanElement>(null);
  const marked = unread > 0;
  const status = statusText(mood, unread);
  const loaded = Boolean(initial) || live.loaded;
  useEffect(() => {
    const glyph = drawing.current?.querySelector('svg');
    if (!loaded || !glyph) return;
    let isLatest = true;
    botIcon(glyph, marked)
      .then((icon) => (isLatest ? api.setBot({ name, status, icon }) : undefined))
      .catch((error: unknown) => {
        console.error('[menu-bar] The bot’s icon was not drawn', error);
      });
    return () => {
      isLatest = false;
    };
  }, [api, loaded, name, look, status, marked]);
  return (
    <span ref={drawing} aria-hidden="true" className="invisible absolute">
      <BotGlyph look={look} />
    </span>
  );
}

/** Such as "Working, 2 new messages". */
function statusText(mood: BotMood, unread: number): string {
  const label = MOOD_LABEL[mood];
  const doing = label.charAt(0).toUpperCase() + label.slice(1);
  if (unread === 0) return doing;
  return `${doing}, ${unread === 1 ? '1 new message' : `${String(unread)} new messages`}`;
}
