import { lazy, Suspense, useEffect, useMemo, useRef, type PointerEvent } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import type { BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { useComposerFileDrop } from '../../../hooks/useComposerFileDrop';
import { useWidth } from '../../../hooks/useWidth';
import { toast } from '../../../lib/toast';
import { accentStyle } from '../accents';
import { useBotStatus } from '../botStatus';
import { accentOf } from '../botView';
import { whyNot } from './act';
import { BotComposer } from './BotComposer';
import { BotFace, BotTopRow } from './BotHeader';
import { BotLinks } from './BotLinks';
import { BotPanel } from './BotPanel';
import { BotThread } from './BotThread';
import { closePanel, setBotUi, useBotUi, type PanelPage } from './botUi';
import { CharacterDialog } from './CharacterDialog';
import { InstructionsDialog } from './InstructionsDialog';
import { CHAT_DRAFT, useAddFiles } from './draft';
import { doingOf, threadEntries } from './thread';
import BotWelcome from '../welcome/BotWelcome';

const BotGallery = lazy(() => import('../kit/BotGallery'));

function stopMeeting() {
  setBotUi({ meetAgain: false });
}

/** The bot's chat, filling the main pane: you text it like a person. */
export default function BotChat() {
  const snapshot = useBot((state) => state.snapshot);
  const { gallery } = useBotUi();

  // The first time, this also has Bot pick what it runs on.
  useEffect(() => {
    bot.open().catch((error: unknown) => {
      toast.error(whyNot(error));
    });
  }, []);

  if (gallery) {
    return (
      <Suspense fallback={null}>
        <BotGallery />
      </Suspense>
    );
  }
  return snapshot && <Conversation snapshot={snapshot} />;
}

function Conversation({ snapshot }: { snapshot: BotSnapshot }) {
  const { panel, dialog, settled, meetAgain, welcome } = useBotUi();
  const met = useBotStatus().met && !meetAgain;
  const meetsHere = !met && welcome === null;
  const messages = useBot((state) => state.homeMessages);
  const doing = useBot(doingOf);
  const { activity: jobs, decisions } = snapshot;
  const entries = useMemo(
    () => threadEntries({ messages, jobs, decisions, settled, doing }),
    [messages, jobs, decisions, settled, doing],
  );

  const drop = useComposerFileDrop(useAddFiles(CHAT_DRAFT));
  const root = useRef<HTMLDivElement>(null);
  const width = useWidth(root);
  const panelWidth = panelWidthFor(panel.page, width);
  const narrow = width - panelWidth < CHAT_MIN_PX;
  const panelOpen = met && panel.open;

  // Over the chat in a narrow window, the panel closes when you go back to the chat.
  const onChatPress = (event: PointerEvent) => {
    if (!narrow || !panelOpen) return;
    if (event.target instanceof Element && event.target.closest('[data-panel-toggle]')) return;
    closePanel();
  };

  return (
    <LayoutGroup id="bot-chat">
      {/* Its own layer, so the Browser host's page draws over the panel that holds its place. */}
      <div
        ref={root}
        style={accentStyle(accentOf(snapshot))}
        className="relative isolate flex h-full min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        <div
          {...drop}
          inert={!met}
          onPointerDown={onChatPress}
          className="bot-pane relative flex min-w-0 flex-1 flex-col"
        >
          <BotTopRow covered={narrow && panelOpen} />
          {/* The chat runs up under the bot's face and fades out before the window's edge. */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-32 bg-gradient-to-b from-bg from-50% to-transparent"
          />
          {/* The rest is here before you meet, behind the welcome, so the bot's
              flight from there to here has nothing else to wait for. */}
          {met && <BotFace talking={doing === 'typing'} />}
          <BotLinks chat={snapshot.home.activeAppSessionId}>
            <BotThread snapshot={snapshot} entries={entries} besidePanel={panel.open} />
          </BotLinks>
          <BotComposer snapshot={snapshot} entries={entries} met={met} besidePanel={panel.open} />
        </div>
        <AnimatePresence>
          {panelOpen && (
            <BotPanel key="panel" snapshot={snapshot} width={panelWidth} overlay={narrow} />
          )}
        </AnimatePresence>
        <AnimatePresence>
          {meetsHere && (
            <motion.div
              key="welcome"
              initial={false}
              exit={{ opacity: 0, pointerEvents: 'none' }}
              transition={{ duration: 0.35 }}
              className="absolute inset-0 z-30 bg-bg"
            >
              <BotWelcome
                snapshot={snapshot}
                place="pane"
                awakeAlready
                onLeave={stopMeeting}
                onMet={stopMeeting}
              />
            </motion.div>
          )}
        </AnimatePresence>
        {dialog === 'character' && <CharacterDialog snapshot={snapshot} />}
        {dialog === 'instructions' && <InstructionsDialog snapshot={snapshot} />}
      </div>
    </LayoutGroup>
  );
}

/** Below this the chat gets too thin beside the panel, so the panel goes over it. */
const CHAT_MIN_PX = 440;

/** As wide as DROIDEX's context panel; what there is to read or watch takes about half. */
function panelWidthFor(page: PanelPage, width: number): number {
  if (page.kind === 'about') return 312;
  if (page.kind === 'job') return 400;
  return Math.round(Math.min(720, Math.max(400, width * 0.52)));
}
