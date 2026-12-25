import { useEffect } from 'react';
import type { BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../features/bot/bot';
import { BotClientError } from '../../features/bot/client';
import { useStoreSelector } from '../../hooks/useStore';
import { preloadLazySurface } from '../../lib/chunkPreloader';
import { notify } from '../../lib/desktop';
import {
  isAppInForeground,
  loadFinishNotificationSettings,
  notificationSnippet,
} from '../../lib/finishNotifications';
import { getLocalStorage } from '../../lib/localStorage';
import { markdownToPlainText } from '../../lib/markdownText';
import { accountUsage, type AccountUsage } from './accounts';
import { isBotChatOpen, onBotChatOpen } from './botChatOpen';
import { publishBotStatus, readBotStatus, useBotStatus } from './botStatus';
import { reactBot } from './botReactions';
import { gladUntil, hasMet, lookOf, moodOf, nameOf } from './botView';
import { BOT_ID } from './chat/botUi';
import { sameLook } from './chat/curatedLooks';
import { doingOf, isOpen, STEADY_MS, type Doing } from './chat/thread';
import { BotWelcomeLayer } from './welcome/BotWelcomeLayer';

const READ_KEY = 'droidex-bot-read-up-to';
const USAGE_AGE_MS = 5 * 60_000;
/** The first reading can miss an agent that is still starting, so the second comes sooner. */
const FIRST_USAGE_AGE_MS = 60_000;

/**
 * The bot while its chat is closed: finds out whether this DROIDEX runs one,
 * keeps its sidebar row current, and tells you what it said when you are away.
 */
export default function BotHost({ welcome }: { welcome: boolean }) {
  const { on } = useBotStatus();
  useFindBot();
  useEffect(followStatus, []);
  useEffect(tellWhenAway, []);
  useEffect(keepUsageFresh, []);
  // Its chat is at hand before you first press its row.
  useEffect(() => {
    if (on) preloadLazySurface('botChat');
  }, [on]);
  return on && welcome ? <BotWelcomeLayer /> : null;
}

/** Without Bot turned on, the sidecar says so and nothing of it shows. */
function useFindBot() {
  const connected = useStoreSelector((state) => state.connection === 'connected');
  const found = useBot((state) => state.snapshot !== null);
  useEffect(() => {
    if (!connected || found) return;
    let looking = true;
    // It answers once every harness has been checked, which can outlast a request.
    const look = () => {
      bot.refresh().catch((error: unknown) => {
        if (looking && error instanceof BotClientError && error.code === 'timeout') look();
      });
    };
    look();
    return () => {
      looking = false;
    };
  }, [connected, found]);
  useEffect(() => {
    if (found) bot.readHome().catch(() => undefined);
  }, [found]);
}

function readUpTo(): number {
  return Number(getLocalStorage()?.getItem(READ_KEY) ?? 0);
}

function markRead(at: number) {
  try {
    getLocalStorage()?.setItem(READ_KEY, String(at));
  } catch {
    // Storage is full or denied: it counts as unread again next launch.
  }
}

function followStatus(): () => void {
  let quota: BotSnapshot['quota'] | undefined;
  let usage: AccountUsage[] = [];
  let seen = bot.getState();
  let doing = doingOf(seen);
  let later: number | undefined;
  let cheered = 0;
  const publish = () => {
    const { snapshot, homeMessages } = seen;
    if (!snapshot) return;
    if (snapshot.quota !== quota) {
      quota = snapshot.quota;
      usage = accountUsage(snapshot);
    }
    const its = homeMessages.filter((message) => message.kind === 'bot');
    const latest = its.at(-1)?.at ?? 0;
    const read = readUpTo();
    if (isBotChatOpen() && isAppInForeground() && latest > read) markRead(latest);
    const previous = readBotStatus();
    const look = lookOf(snapshot);
    const mood = moodOf(snapshot, doing);
    window.clearTimeout(later);
    if (mood === 'done') {
      const until = gladUntil(snapshot);
      if (previous.on && until > cheered) reactBot(BOT_ID, { kind: 'hop' });
      cheered = until;
      later = window.setTimeout(publish, until - Date.now());
    }
    publishBotStatus({
      on: true,
      met: hasMet(snapshot),
      name: nameOf(snapshot),
      // The same face keeps its identity, so nothing that draws it starts over.
      look: sameLook(look, previous.look) ? previous.look : look,
      mood,
      unread: isBotChatOpen() ? 0 : its.filter(({ at }) => at > read).length,
      usage,
      share: snapshot.delegation.quotaShare,
    });
  };
  publish();
  let wanted = doing;
  let settle: number | undefined;
  const follow = (next: Doing | null) => {
    // The rows of one step stream by, and must not start its wait over.
    if (next === wanted) return;
    wanted = next;
    window.clearTimeout(settle);
    const show = () => {
      doing = next;
      publish();
    };
    if (doing && next && next !== 'typing') settle = window.setTimeout(show, STEADY_MS);
    else show();
  };
  const stops = [
    bot.subscribe(() => {
      const { snapshot, homeMessages } = seen;
      seen = bot.getState();
      follow(doingOf(seen));
      // Its live rows change nothing else of this.
      if (seen.snapshot !== snapshot || seen.homeMessages !== homeMessages) publish();
    }),
    onBotChatOpen(publish),
  ];
  window.addEventListener('focus', publish);
  return () => {
    stops.forEach((stop) => {
      stop();
    });
    window.removeEventListener('focus', publish);
    window.clearTimeout(later);
    window.clearTimeout(settle);
  };
}

/** Your plans are used elsewhere too, so what the sidebar shows is read again now and then. */
function keepUsageFresh(): () => void {
  let readAt = Date.now();
  let age = FIRST_USAGE_AGE_MS;
  const again = () => {
    if (!bot.getState().snapshot || document.hidden || Date.now() - readAt < age) return;
    readAt = Date.now();
    age = USAGE_AGE_MS;
    bot.refresh().catch(() => undefined);
  };
  const timer = setInterval(again, 60_000);
  window.addEventListener('focus', again);
  return () => {
    clearInterval(timer);
    window.removeEventListener('focus', again);
  };
}

/** Its texts and requests as notifications, by the same settings as finished chats. */
function tellWhenAway(): () => void {
  let heard = bot.getState();
  return bot.subscribe(() => {
    const before = heard;
    heard = bot.getState();
    if (!heard.snapshot || !before.snapshot || !before.homeLoaded) return;
    const said = heard.homeMessages.at(-1);
    const texted =
      said?.kind === 'bot' && !before.homeMessages.some(({ id }) => id === said.id)
        ? said.text
        : null;
    const known = before.snapshot.decisions;
    const asks = heard.snapshot.decisions.some(
      (decision) => isOpen(decision) && !known.some(({ id }) => id === decision.id),
    );
    if (texted === null && !asks) return;
    const settings = loadFinishNotificationSettings();
    if (!settings.enabled || isAppInForeground()) return;
    notify(
      nameOf(heard.snapshot),
      texted === null
        ? 'It needs your answer before it goes on.'
        : notificationSnippet(markdownToPlainText(texted)),
      { silent: !settings.playSound },
    ).catch(() => undefined);
  });
}
