// Every part of the Bot's UI on one page, live: the place to judge the set, and
// to look first when the Bot learns to show something new.

import { useEffect, useState, type ComponentType } from 'react';
import { Moon, Sun } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { accentStyle } from '../components/bots/accents';
import BotHost from '../components/bots/BotHost';
import { closeBotChat, useBotChatOpen } from '../components/bots/botChatOpen';
import { accentOf } from '../components/bots/botView';
import BotChat from '../components/bots/chat/BotChat';
import { SidebarBotRow } from '../components/bots/SidebarBotRow';
import { Page, PageHeader } from '../components/ui/Page';
import { Row } from '../components/ui/Row';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { useBot } from '../features/bot/bot';
import { initialState, useStoreDispatch } from '../hooks/useStore';
import { applyTheme, DEFAULT_THEME } from '../lib/theme';
import { CardsPage } from './CardsPage';
import { CharacterPage } from './CharacterPage';
import { ChatPage } from './ChatPage';
import { MenuBarPage } from './MenuBarPage';
import { SAMPLE_CHATS } from './sampleBot';
import { SettingsPage } from './SettingsPage';

type Scheme = 'light' | 'dark';

const PAGES: {
  title: string;
  description: string;
  View: ComponentType<{ snapshot: BotSnapshot; scheme: Scheme }>;
}[] = [
  {
    title: 'Character',
    description: 'Its face, what each mood looks like, and the small marks that stand for a state.',
    View: CharacterPage,
  },
  {
    title: 'Chat',
    description: 'What a conversation is made of. Press the Bot’s row to see it all together.',
    View: ChatPage,
  },
  {
    title: 'Cards',
    description:
      'What it shows when words are not enough. Approve, merge or take over to see each state.',
    View: CardsPage,
  },
  {
    title: 'Menu bar',
    description:
      'Its icon, and its chat in the panel under it. Drag the bottom edge, or press the bar on it.',
    View: MenuBarPage,
  },
  {
    title: 'Settings',
    description: 'What you can change, what it keeps for you, and what it uses.',
    View: SettingsPage,
  },
];

export function BotKit() {
  const [page, setPage] = useState(PAGES[0]);
  const [scheme, setScheme] = useState<Scheme>('dark');
  const chatting = useBotChatOpen();
  const snapshot = useBot((state) => state.snapshot);
  useEffect(() => {
    applyTheme({ ...initialState.theme, ...DEFAULT_THEME[scheme] });
  }, [scheme]);
  const dispatch = useStoreDispatch();
  useEffect(() => {
    for (const session of SAMPLE_CHATS) dispatch({ type: 'SESSION_UPDATED', session });
  }, [dispatch]);
  if (!snapshot) return null;

  const { title, description, View } = page;
  return (
    <div
      style={accentStyle(accentOf(snapshot))}
      className="flex h-screen flex-col bg-bg text-primary md:flex-row"
    >
      <BotHost welcome={false} />
      <nav aria-label="Bot kit" className="flex shrink-0 flex-col gap-4 bg-sidebar p-2 md:w-60">
        <h1 className="px-3 pt-3 text-heading">Bot kit</h1>
        <div>
          <SidebarBotRow />
          {PAGES.map((one) => (
            <Row
              key={one.title}
              icon={null}
              label={one.title}
              active={!chatting && one === page}
              onClick={() => {
                closeBotChat();
                setPage(one);
              }}
            />
          ))}
        </div>
        <SegmentedControl
          label="Theme"
          options={[
            { value: 'light', label: 'Light', icon: Sun },
            { value: 'dark', label: 'Dark', icon: Moon },
          ]}
          value={scheme}
          onChange={setScheme}
          className="mx-3 self-start md:mt-auto"
        />
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1">
        {chatting ? (
          <BotChat />
        ) : (
          <Page key={title} measure="wide">
            <PageHeader title={title} description={description} />
            <div className="flex flex-col gap-6 pb-10">
              <View snapshot={snapshot} scheme={scheme} />
            </div>
          </Page>
        )}
      </main>
    </div>
  );
}
