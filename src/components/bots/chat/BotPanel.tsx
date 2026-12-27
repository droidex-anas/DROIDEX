import { useRef } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, Pencil } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { SPRING, TRANSITION, prefersReducedMotion } from '../../../lib/motion';
import { BackButton } from '../../ui/BackButton';
import { EmptyState } from '../../ui/EmptyState';
import { LazyBoundary } from '../../ui/LazyBoundary';
import { Tabs } from '../../ui/SegmentedControl';
import { cn } from '../../ui/cn';
import { useScrolling } from '../../ui/useScrolling';
import { BotAvatar } from '../BotAvatar';
import { useBotStatus } from '../botStatus';
import { ActivityTab } from './ActivityTab';
import { FACE_FLIGHT, FACE_LAYOUT_ID, PanelToggle } from './BotHeader';
import {
  BOT_ID,
  closePanel,
  openDialog,
  setPanel,
  showPage,
  useBotUi,
  type PanelPage,
  type PanelTab,
} from './botUi';
import { AgentPage } from './AgentPage';
import { BrowserPage } from './BrowserPage';
import { CustomizeTab } from './CustomizeTab';
import { FilesTab } from './FilesTab';
import { JobPage } from './JobPage';
import { SuggestionPage } from './SuggestionPage';
import { useBotEscape } from './useBotEscape';

const TABS = [
  { value: 'activity', label: 'Activity' },
  { value: 'files', label: 'Files' },
  { value: 'customize', label: 'Customize' },
] as const satisfies readonly { value: PanelTab; label: string }[];

const tabId = (tab: PanelTab) => `bot-panel-tab-${tab}`;
const PANEL_ID = 'bot-panel-body';

const PAGE_TITLE: Record<PanelPage['kind'], string | undefined> = {
  about: undefined,
  job: 'Job',
  suggestion: 'Suggested',
  agent: 'Agent',
  browser: 'Browser',
};

/** An agent's chat goes back to its job, and everything else to the bot. */
function pageBefore(page: PanelPage): PanelPage {
  return page.kind === 'agent' ? { kind: 'job', id: page.id } : { kind: 'about' };
}

/**
 * Beside the chat: everything about the bot, one of its jobs, an agent at work
 * or its browser. It opens with the window strip, so its toggle sits exactly
 * where the chat's was. Docked with the one line a docked panel takes; over the chat
 * when the window is too narrow for both.
 */
export function BotPanel({
  snapshot,
  width,
  overlay,
}: {
  snapshot: BotSnapshot;
  width: number;
  overlay: boolean;
}) {
  const still = prefersReducedMotion();
  const { name } = useBotStatus();
  const { page } = useBotUi().panel;
  const title = PAGE_TITLE[page.kind];
  useBotEscape(closePanel);

  return (
    <motion.aside
      aria-label={title ?? `About ${name}`}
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
      <header
        data-electron-drag-region
        className="window-strip flex items-center justify-end gap-1 px-2"
      >
        {title && (
          <>
            <BackButton
              onClick={() => {
                showPage(pageBefore(page));
              }}
            />
            <h1 className="min-w-0 flex-1 truncate text-body-strong text-primary">{title}</h1>
          </>
        )}
        <PanelToggle open />
      </header>
      <LazyBoundary
        // Another page starts fresh.
        key={JSON.stringify(page)}
        error={
          <EmptyState
            icon={AlertTriangle}
            title="This didn’t open"
            description="Go back and open it again. The chat is fine."
          />
        }
      >
        <Page page={page} snapshot={snapshot} />
      </LazyBoundary>
    </motion.aside>
  );
}

function Page({ page, snapshot }: { page: PanelPage; snapshot: BotSnapshot }) {
  switch (page.kind) {
    case 'about':
      return <About snapshot={snapshot} />;
    case 'job':
      return <JobPage id={page.id} snapshot={snapshot} />;
    case 'suggestion':
      return <SuggestionPage workspace={page.workspace} taskKey={page.key} />;
    case 'agent':
      return <AgentPage id={page.id} chat={page.chat} snapshot={snapshot} />;
    case 'browser':
      return <BrowserPage chat={page.chat} snapshot={snapshot} />;
  }
}

function About({ snapshot }: { snapshot: BotSnapshot }) {
  const { name, look, mood } = useBotStatus();
  const { tab } = useBotUi().panel;
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrolling(scrollRef);
  return (
    <>
      <div className="flex flex-col items-center px-4 pb-4">
        <motion.button
          type="button"
          layoutId={FACE_LAYOUT_ID}
          transition={FACE_FLIGHT}
          aria-label={`Change how ${name} looks`}
          onClick={() => {
            openDialog('character');
          }}
          className="flex rounded-full"
        >
          <BotAvatar look={look} mood={mood} size={72} botId={BOT_ID} interactive />
        </motion.button>
        <h2 className="mt-1 max-w-full text-heading text-primary">
          <button
            type="button"
            title="Change its name and look"
            onClick={() => {
              openDialog('character');
            }}
            // As much room before the name as the pencil takes after it, so the name stays centred.
            className="flex max-w-full items-center gap-2 rounded-md py-1 pl-7 pr-2 transition-colors duration-quick ease-out hover:bg-elevated"
          >
            <span className="truncate">{name}</span>
            <Pencil aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
          </button>
        </h2>
        <Tabs
          label={`About ${name}`}
          options={TABS}
          value={tab}
          onChange={(next) => {
            setPanel({ tab: next });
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
        aria-labelledby={tabId(tab)}
        className="scrollbar-while-scrolling min-h-0 flex-1 overflow-y-auto px-1 pb-6"
      >
        {tab === 'activity' && <ActivityTab snapshot={snapshot} />}
        {tab === 'files' && <FilesTab />}
        {tab === 'customize' && <CustomizeTab snapshot={snapshot} />}
      </div>
    </>
  );
}
