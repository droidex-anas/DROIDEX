import { useRef } from 'react';
import { motion } from 'framer-motion';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { PanelHeader } from '../../ui/PanelHeader';
import { Tabs } from '../../ui/SegmentedControl';
import { cn } from '../../ui/cn';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { BrowserView } from '../kit/BrowserCards';
import { ActivityTab } from './ActivityTab';
import { FACE_FLIGHT, FACE_LAYOUT_ID, PanelToggle } from './BotHeader';
import { BOT_ID, openDialog, setPanel, type BotChatState, type PanelTab } from './chatStore';
import { CustomizeTab } from './CustomizeTab';
import { FilesTab } from './FilesTab';
import { SamplePage } from './SamplePage';
import { useBotEscape } from './useBotEscape';
import { handBack, takeOver } from './workActions';

const TABS = [
  { value: 'activity', label: 'Activity' },
  { value: 'files', label: 'Files' },
  { value: 'customize', label: 'Customize' },
] as const satisfies readonly { value: PanelTab; label: string }[];

const tabId = (tab: PanelTab) => `bot-panel-tab-${tab}`;
const PANEL_ID = 'bot-panel-body';

const closePanel = () => {
  setPanel({ open: false });
};

/**
 * Beside the chat: everything about the bot, or its browser. It opens with the
 * same 36px row as DROIDEX's other panels, so its toggle sits exactly where
 * the chat's was. Docked with the one line a docked panel takes; over the chat
 * when the window is too narrow for both.
 */
export function BotPanel({
  chat,
  width,
  overlay,
}: {
  chat: BotChatState;
  width: number;
  overlay: boolean;
}) {
  const still = prefersReducedMotion();
  const browsing = chat.panel.view === 'browser';
  useBotEscape(closePanel);

  return (
    <motion.aside
      aria-label={browsing ? `${chat.name}'s browser` : `About ${chat.name}`}
      initial={still ? { opacity: 0, width } : { x: width, width }}
      animate={{ x: 0, opacity: 1, width, transition: still ? TRANSITION.open : SPRING.panel }}
      exit={
        still
          ? { opacity: 0, transition: TRANSITION.close }
          : { x: width, transition: { ...SPRING.panel, stiffness: 520 } }
      }
      className={cn(
        'z-20 flex h-full shrink-0 flex-col overflow-hidden bg-bg',
        overlay
          ? 'absolute inset-y-0 right-0 shadow-lg'
          : // eslint-disable-next-line design-policy/design-tokens -- rules.md: a docked panel beside the transcript takes divider-strong
            'relative border-l border-divider-strong',
      )}
    >
      <PanelHeader
        data-electron-drag-region
        title={browsing ? 'Browser' : undefined}
        className={cn(browsing && 'pl-4')}
      >
        <PanelToggle open />
      </PanelHeader>
      {browsing ? <Browsing chat={chat} /> : <About chat={chat} />}
    </motion.aside>
  );
}

function Browsing({ chat }: { chat: BotChatState }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);
  const item = chat.items.findLast((candidate) => candidate.kind === 'browser');
  if (!item) return null;
  return (
    <div ref={scrollRef} className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto">
      <BrowserView
        browser={item.browser}
        look={chat.look}
        page={<SamplePage page={item.page} />}
        onTakeOver={() => {
          takeOver(item);
        }}
        onHandBack={() => {
          handBack(item);
        }}
      />
    </div>
  );
}

function About({ chat }: { chat: BotChatState }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);
  return (
    <>
      <div className="flex flex-col items-center px-4 pb-4">
        <motion.button
          type="button"
          layoutId={FACE_LAYOUT_ID}
          transition={FACE_FLIGHT}
          aria-label={`Change how ${chat.name} looks`}
          onClick={() => {
            openDialog('character');
          }}
          className="flex rounded-full"
        >
          <BotAvatar
            look={chat.look}
            mood={chat.mood}
            size={72}
            botId={BOT_ID}
            talking={chat.typing}
            interactive
          />
        </motion.button>
        <h2 className="mt-2 max-w-full truncate text-heading text-primary">{chat.name}</h2>
        <Tabs
          label={`About ${chat.name}`}
          options={TABS}
          value={chat.panel.tab}
          onChange={(tab) => {
            setPanel({ tab });
          }}
          tabId={tabId}
          panelId={PANEL_ID}
          fill
          className="mt-4 w-full"
        />
      </div>
      <div
        id={PANEL_ID}
        ref={scrollRef}
        role="tabpanel"
        aria-labelledby={tabId(chat.panel.tab)}
        className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto px-1 pb-6"
      >
        {chat.panel.tab === 'activity' && <ActivityTab chat={chat} />}
        {chat.panel.tab === 'files' && <FilesTab chat={chat} />}
        {chat.panel.tab === 'customize' && <CustomizeTab chat={chat} />}
      </div>
    </>
  );
}
