import { useEffect, useState } from 'react';
import type { BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../features/bot/bot';
import { BotClientError, type BotClientState } from '../../features/bot/client';
import { subscribeVisibilityChange } from '../../hooks/useDocumentVisible';
import { useStoreApi, useStoreSelector } from '../../hooks/useStore';
import { isAppInForeground, onAppFocusChange } from '../../lib/appFocus';
import { preloadLazySurface } from '../../lib/chunkPreloader';
import { getLocalStorage } from '../../lib/localStorage';
import { menuBarApi } from '../../lib/menuBar';
import { BotMenuBarIcon, type IconStatus } from '../../menu-bar/BotMenuBarIcon';
import { accountUsage, withLastReading, type AccountUsage } from './accounts';
import { isBotChatOpen, onBotChatOpen } from './botChatOpen';
import { BotNewsTeller } from './BotNewsTeller';
import { publishBotStatus, readBotStatus, useBotStatus } from './botStatus';
import { reactBot } from './botReactions';
import { gladUntil, hasMet, lookOf, moodOf, nameOf } from './botView';
import { BOT_ID, readBotUi, setBotUi, type BotUi } from './chat/botUi';
import { sameLook } from './chat/curatedLooks';
import { rememberBot, rememberUsage } from './lastKnown';
import { appSteps, doingOf, isOnPage, STEADY_MS, type Doing } from './chat/doing';
import { BotWelcomeLayer } from './welcome/BotWelcomeLayer';

const READ_KEY = 'droidex-bot-read-up-to';
const USAGE_AGE_MS = 5 * 60_000;
/** The first reading can miss an agent that is still starting, so the second comes sooner. */
const FIRST_USAGE_AGE_MS = 60_000;

/**
 * The bot while its chat is closed: loads it, keeps its sidebar row current,
 * and tells you what it said when you are away.
 */
export default function BotHost({
  welcome,
  inPanel = false,
  onHomeRead,
}: {
  welcome: boolean;
  inPanel?: boolean;
  /** The first read of its messages is over, also where it failed. */
  onHomeRead?: (isOver: true) => void;
}) {
  const store = useStoreApi();
  const { loaded, met, name, look, usage } = useBotStatus();
  useLoadBot(inPanel, onHomeRead);
  useEffect(rememberBot, [met, name, look]);
  useEffect(rememberUsage, [loaded, usage]);
  useEffect(() => followStatus(() => store.getState().settingsOpen, store.subscribe), [store]);
  useEffect(keepUsageFresh, []);
  // Its chat is at hand before you first press its row.
  useEffect(() => {
    if (loaded && !inPanel) preloadLazySurface('botChat');
  }, [loaded, inPanel]);
  if (!loaded) return inPanel ? null : <InitialIcon />;
  return (
    <>
      <BotNewsTeller cards={!inPanel} />
      {welcome && <BotWelcomeLayer />}
    </>
  );
}

/** From it or one of its teammates, and not from you or a note of the app's. */
const isIts = ({ kind }: BotClientState['homeMessages'][number]) =>
  kind === 'bot' || kind === 'teammate' || kind === 'proposal';

function InitialIcon() {
  const api = menuBarApi();
  const connected = useStoreSelector((state) => state.connection === 'connected');
  const [initial, setInitial] = useState<IconStatus>();
  useEffect(() => {
    if (!api || !connected) return;
    let active = true;
    bot
      .preview()
      .then((preview) => {
        if (!active || !preview) return;
        const { snapshot, messages } = preview;
        const read = readUpTo();
        setInitial({
          name: nameOf(snapshot),
          look: lookOf(snapshot),
          mood: moodOf(snapshot, null),
          unread: messages.filter((message) => isIts(message) && message.at > read).length,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, connected]);
  return api && initial ? <BotMenuBarIcon api={api} initial={initial} /> : null;
}

/** If it cannot start, its chat says why. */
function useLoadBot(inPanel: boolean, onHomeRead?: (isOver: true) => void) {
  const connected = useStoreSelector((state) => state.connection === 'connected');
  const found = useBot((state) => state.snapshot !== null);
  useEffect(() => {
    if (!connected || found) return;
    let looking = true;
    // The panel needs the current chat at once. Opening it refreshes the harnesses.
    const look = () => {
      bot.refresh(inPanel).catch((error: unknown) => {
        if (looking && error instanceof BotClientError && error.code === 'timeout') look();
      });
    };
    look();
    return () => {
      looking = false;
    };
  }, [connected, found, inPanel]);
  useEffect(() => {
    if (!found) return;
    void bot
      .readHome()
      .catch(() => undefined)
      .then(() => onHomeRead?.(true));
  }, [found, onHomeRead]);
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

/** Once at a page, it is at it until the turn ends: words of its own in between do not end that. */
function followPage(state: BotClientState) {
  const { browsing } = readBotUi();
  if (!state.snapshot?.home.busy) {
    if (browsing?.live) setBotUi({ browsing: { ...browsing, live: false } });
  } else if (!browsing?.live && isOnPage(state))
    setBotUi({ browsing: { since: Date.now(), live: true } });
}

/** Keeps the steps it took in apps this turn: words of its own clear the live rows before them. */
function followApp({ snapshot, homeLive }: BotClientState) {
  const { inApp } = readBotUi();
  if (!snapshot?.home.busy) {
    if (inApp?.live) setBotUi({ inApp: { ...inApp, live: false } });
    return;
  }
  const latest = appSteps(homeLive);
  const {
    since,
    steps,
  }: Omit<NonNullable<BotUi['inApp']>, 'live'> = inApp?.live
    ? inApp
    : { since: Date.now(), steps: [] };
  // Most changes are to its words, which leave these rows as they were.
  if (latest.every((step) => steps.includes(step))) return;
  const renewed = new Set(latest.map(({ id }) => id));
  const earlier = steps.filter(({ id }) => !renewed.has(id));
  setBotUi({ inApp: { since, live: true, steps: [...earlier, ...latest] } });
}

function followStatus(
  isSettingsOpen: () => boolean,
  subscribeStore: (listener: () => void) => () => void,
): () => void {
  let quota: BotSnapshot['quota'] | undefined;
  let usage: AccountUsage[] = [];
  let seen = bot.getState();
  let doing = doingOf(seen);
  let settingsOpen = isSettingsOpen();
  let later: number | undefined;
  let cheered = 0;
  const publish = () => {
    const { snapshot, homeMessages } = seen;
    if (!snapshot) return;
    if (snapshot.quota !== quota) {
      quota = snapshot.quota;
      usage = withLastReading(accountUsage(snapshot), readBotStatus().usage);
    }
    const its = homeMessages.filter(isIts);
    const latest = its.at(-1)?.at ?? 0;
    const chatVisible = isBotChatOpen() && !isSettingsOpen();
    let read = readUpTo();
    if (chatVisible && isAppInForeground() && latest > read) {
      markRead(latest);
      read = latest;
    }
    const previous = readBotStatus();
    const look = lookOf(snapshot);
    const mood = moodOf(snapshot, doing);
    window.clearTimeout(later);
    if (mood === 'done') {
      const until = gladUntil(snapshot);
      if (previous.loaded && until > cheered) reactBot(BOT_ID, { kind: 'hop' });
      cheered = until;
      later = window.setTimeout(publish, until - Date.now());
    }
    publishBotStatus({
      loaded: true,
      met: hasMet(snapshot),
      name: nameOf(snapshot),
      chat: snapshot.home.activeAppSessionId,
      // The same face keeps its identity, so nothing that draws it starts over.
      look: sameLook(look, previous.look) ? previous.look : look,
      mood,
      unread: its.filter(({ at }) => at > read).length,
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
      followPage(seen);
      followApp(seen);
      // Its live rows change nothing else of this.
      if (seen.snapshot !== snapshot || seen.homeMessages !== homeMessages) publish();
    }),
    onBotChatOpen(publish),
    onAppFocusChange(publish),
    subscribeVisibilityChange(publish),
    subscribeStore(() => {
      const next = isSettingsOpen();
      if (next === settingsOpen) return;
      settingsOpen = next;
      publish();
    }),
  ];
  // The menu bar panel and the app's window each read it for the other.
  const onStorage = ({ key }: StorageEvent) => {
    if (key === READ_KEY) publish();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    stops.forEach((stop) => {
      stop();
    });
    window.removeEventListener('storage', onStorage);
    window.clearTimeout(later);
    window.clearTimeout(settle);
  };
}

/** Your plans are used elsewhere too, so what the sidebar shows is read again now and then. */
function keepUsageFresh(): () => void {
  let readAt = Date.now();
  let age = FIRST_USAGE_AGE_MS;
  const again = () => {
    if (!readBotStatus().loaded || document.hidden || Date.now() - readAt < age) return;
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
