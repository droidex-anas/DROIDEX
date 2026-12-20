import { useRef } from 'react';
import { motion } from 'framer-motion';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { Tabs } from '../../ui/SegmentedControl';
import { cn } from '../../ui/cn';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { ActivityTab } from './ActivityTab';
import { FACE_LAYOUT_ID } from './BotHeader';
import { BOT_ID, openDialog, setPanel, type BotChatState, type PanelTab } from './chatStore';
import { CustomizeTab } from './CustomizeTab';
import { FilesTab } from './FilesTab';
import { useBotEscape } from './useBotEscape';

const PANEL_WIDTH = 320;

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
 * Everything about the bot beside its chat, as in Dots: its face (which flies
 * here from the top of the chat), its name, and what it did, made and can do.
 * Docked with the one line a docked panel takes; over the chat in a narrow window.
 */
export function BotPanel({ chat, overlay }: { chat: BotChatState; overlay: boolean }) {
  const still = prefersReducedMotion();
  useBotEscape(closePanel);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);

  return (
    <motion.aside
      aria-label={`About ${chat.name}`}
      initial={still ? { opacity: 0 } : { x: PANEL_WIDTH }}
      animate={{ x: 0, opacity: 1, transition: still ? TRANSITION.open : SPRING.panel }}
      exit={
        still
          ? { opacity: 0, transition: TRANSITION.close }
          : { x: PANEL_WIDTH, transition: { ...SPRING.panel, stiffness: 520 } }
      }
      style={{ width: PANEL_WIDTH }}
      className={cn(
        'flex h-full shrink-0 flex-col bg-bg',
        overlay
          ? 'absolute inset-y-0 right-0 z-20 shadow-lg'
          : // eslint-disable-next-line design-policy/design-tokens -- rules.md: a docked panel beside the transcript takes divider-strong
            'border-l border-divider-strong',
      )}
    >
      <div data-electron-drag-region className="h-9 shrink-0" />
      <div className="flex flex-col items-center px-5 pb-4 pt-3">
        <motion.button
          type="button"
          layoutId={FACE_LAYOUT_ID}
          transition={SPRING.panel}
          aria-label={`Change how ${chat.name} looks`}
          onClick={() => {
            openDialog('character');
          }}
          className="rounded-full"
        >
          <BotAvatar
            look={chat.look}
            mood={chat.mood}
            size={64}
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
          className="mt-4"
        />
      </div>
      <div
        id={PANEL_ID}
        ref={scrollRef}
        role="tabpanel"
        aria-labelledby={tabId(chat.panel.tab)}
        className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto px-2 pb-6"
      >
        {chat.panel.tab === 'activity' && <ActivityTab chat={chat} />}
        {chat.panel.tab === 'files' && <FilesTab chat={chat} />}
        {chat.panel.tab === 'customize' && <CustomizeTab chat={chat} />}
      </div>
    </motion.aside>
  );
}
