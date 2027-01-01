import { useEffect, useMemo, useRef, type PointerEvent, type ReactNode } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { addressees, type BotSnapshot } from '@droidex/protocol';
import { bot, useBot } from '../../../features/bot/bot';
import { useTeammates } from '../../../features/teammates/client';
import { useComposerFileDrop } from '../../../hooks/useComposerFileDrop';
import { useWidth } from '../../../hooks/useWidth';
import { toast } from '../../../lib/toast';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { accentStyle } from '../accents';
import { BotAvatar } from '../BotAvatar';
import { useBotStatus } from '../botStatus';
import { accentOf, whoIsAt } from '../botView';
import { whyNot } from './act';
import { BotComposer } from './BotComposer';
import { BotFace, BotTopRow } from './BotHeader';
import { BotLinks } from './BotLinks';
import { BotPanel } from './BotPanel';
import { BotThread } from './BotThread';
import { useWelcomeCover } from '../botChatOpen';
import { closePanel, closeReading, useBotUi, type PanelPage } from './botUi';
import { CharacterDialog } from './CharacterDialog';
import { InstructionsDialog } from './InstructionsDialog';
import { CHAT_DRAFT, useAddFiles } from './draft';
import { useOpenPage } from './LivePage';
import { closePageWindow } from './pageControl';
import { PageWindow } from './PageWindow';
import { fitPanel, halfOf, ROWS_PX } from './panelFit';
import { ReadingSheet } from './ReadingSheet';
import { doingOf } from './doing';
import { threadEntries } from './thread';
import BotWelcome from '../welcome/BotWelcome';

/** The first time, this also has Bot pick what it runs on. */
function open() {
  bot.open().catch((error: unknown) => {
    // With nothing to show yet, the chat itself says so.
    if (bot.getState().snapshot) toast.error(whyNot(error));
  });
}

/** The bot's chat, filling the main pane: you text it like a person. */
export default function BotChat({
  phoneNav,
  onOpenApp,
  onReady,
  takesFocus = true,
}: {
  phoneNav?: ReactNode;
  /** Opens this chat in DROIDEX's own window, where it stands outside it. */
  onOpenApp?: () => void;
  /** The field can take the keyboard. */
  onReady?: () => void;
  /** The field takes the keyboard. False while the chat is shown without being asked for. */
  takesFocus?: boolean;
}) {
  const snapshot = useBot((state) => state.snapshot);
  const failure = useBot(({ status, error }) => (status === 'error' ? error : null));

  useEffect(open, []);

  return (
    <div className="relative min-h-0 min-w-0 flex-1 phone:pt-safe">
      {snapshot ? (
        <Conversation
          snapshot={snapshot}
          onOpenApp={onOpenApp}
          onReady={onReady}
          takesFocus={takesFocus}
        />
      ) : (
        <NotHereYet failure={failure} onRetry={open} />
      )}
      {phoneNav && <PhoneNav>{phoneNav}</PhoneNav>}
    </div>
  );
}

/** The phone's way out, over the chat and its welcome but never over the open panel. */
function PhoneNav({ children }: { children: ReactNode }) {
  const { met } = useBotStatus();
  const { panel } = useBotUi();
  if (met && panel.open) return null;
  return (
    <div className="absolute left-0 top-0 z-40 pt-safe">
      <div className="window-strip flex items-center gap-2 px-2">{children}</div>
    </div>
  );
}

/** While it loads, which can take a moment after launch, and when it could not. */
function NotHereYet({ failure, onRetry }: { failure: string | null; onRetry: () => void }) {
  const { name, look } = useBotStatus();
  const face = <BotAvatar look={look} mood={failure ? 'stuck' : 'thinking'} size={72} />;
  return (
    <div className="flex h-full min-w-0 flex-1 items-center justify-center px-6">
      {failure ? (
        <EmptyState
          illustration={face}
          title={`${name} could not start`}
          description={failure}
          className="max-w-md"
        >
          <Button onClick={onRetry}>Try again</Button>
        </EmptyState>
      ) : (
        <div role="status" aria-label={`Loading ${name}`}>
          {face}
        </div>
      )}
    </div>
  );
}

function Conversation({
  snapshot,
  onOpenApp,
  onReady,
  takesFocus,
}: {
  snapshot: BotSnapshot;
  onOpenApp: (() => void) | undefined;
  onReady?: () => void;
  takesFocus: boolean;
}) {
  const { panel, dialog, pageWindow, settled, inApp } = useBotUi();
  const welcome = useWelcomeCover();
  const met = useBotStatus().met;
  const meetsHere = !met && welcome === null;
  const saved = useBot((state) => state.homeMessages);
  const sending = useBot((state) => state.homeSending);
  const doing = useBot(doingOf);
  const page = useOpenPage(snapshot.home.activeAppSessionId);
  const app = inApp?.since ?? null;
  const teammates = useTeammates((all) => all.teammates);
  const { activity: jobs, decisions, home } = snapshot;
  const entries = useMemo(
    () =>
      threadEntries({
        // One on its way says already whom it is for, so nothing moves once it is saved.
        messages: [
          ...saved,
          ...sending.map((one) => {
            if (one.kind !== 'user') return one;
            const to = addressees(one.text, teammates).map(({ id }) => id);
            return to.length > 0 ? { ...one, to } : one;
          }),
        ],
        jobs,
        decisions,
        settled,
        page,
        app,
        atWork: teammates.filter(({ id }) => home.teammates?.includes(id)),
        doing,
      }),
    [saved, sending, jobs, decisions, settled, page, app, home.teammates, teammates, doing],
  );

  // Left from under them, such as by a notification, neither waits for your return.
  useEffect(
    () => () => {
      closePageWindow();
      closeReading();
    },
    [],
  );

  const drop = useComposerFileDrop(useAddFiles(CHAT_DRAFT));
  const root = useRef<HTMLDivElement>(null);
  const width = useWidth(root);
  const { width: panelWidth, overlay: narrow } = fitPanel(panelWidthFor(panel.page, width), width);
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
          className="bot-pane relative min-w-0 flex-1"
        >
          <BotTopRow covered={narrow && panelOpen} onOpenApp={onOpenApp} />
          {/* The chat runs up under the bot's face and fades out before the window's edge. */}
          <div
            aria-hidden="true"
            className="bot-face-fade pointer-events-none absolute inset-x-0 top-0 z-10 h-32 bg-gradient-to-b from-bg from-75% to-transparent"
          />
          {/* The rest is here before you meet, behind the welcome, so the bot's
              flight from there to here has nothing else to wait for. */}
          {met && <BotFace talking={doing === 'typing'} />}
          <BotLinks chat={snapshot.home.activeAppSessionId}>
            <BotThread snapshot={snapshot} entries={entries} besidePanel={panel.open} />
            <ReadingSheet />
          </BotLinks>
          <BotComposer
            snapshot={snapshot}
            entries={entries}
            onReady={onReady}
            takesFocus={met && takesFocus}
            met={met}
            besidePanel={panel.open}
          />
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
              <BotWelcome snapshot={snapshot} place="pane" awakeAlready />
            </motion.div>
          )}
        </AnimatePresence>
        {dialog === 'character' && <CharacterDialog snapshot={snapshot} />}
        {dialog === 'instructions' && <InstructionsDialog snapshot={snapshot} />}
        {pageWindow && <PageWindow chat={pageWindow} name={whoIsAt(pageWindow, snapshot)} />}
      </div>
    </LayoutGroup>
  );
}

/** What there is to read or watch takes about half. */
function panelWidthFor(page: PanelPage, room: number): number {
  if (page.kind === 'about') return ROWS_PX;
  if (page.kind === 'job' || page.kind === 'suggestion') return 400;
  return halfOf(room);
}
