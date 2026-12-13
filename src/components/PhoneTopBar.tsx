import { useRef, useState } from 'react';
import { Ellipsis, PanelLeft, PanelRight, Plus, Search, Settings } from '@droidex/icons';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { chatDisplayTitle } from '../lib/chatMetadata';
import { resolveNewChatCwd } from '../lib/workspaces';
import { useTabItems } from '../features/tabs/tabItems';
import { ContextListIcon } from './ContextListIcon';
import { Button } from './ui/Button';
import { Menu } from './ui/Menu';

const VIEW_TITLES = {
  projects: 'Projects',
  'pull-requests': 'Pull requests',
  automations: 'Automations',
  library: 'Library',
} as const;

/**
 * The phone's top row, in place of the tab strip and the window's floating
 * controls: the navigation drawer's button, a new chat, what is on screen and
 * one overflow menu for everything else. The buttons keep their desktop size;
 * only their touch targets grow (rules.md "Phone").
 */
export default function PhoneTopBar({
  navOpen,
  onOpenNav,
  onOpenContext,
  onOpenUtility,
}: {
  navOpen: boolean;
  /** Absent when the drawer could not load, so there is nothing to open. */
  onOpenNav?: () => void;
  /** Absent while there is no context to show. */
  onOpenContext?: () => void;
  /** Absent without a session to open tools for. */
  onOpenUtility?: () => void;
}) {
  const dispatch = useStoreDispatch();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const tabs = useTabItems();
  const { title, home, newChatCwd, activeTabId } = useStoreSelector((current) => {
    const session = current.activeAppSessionId
      ? current.sessions[current.activeAppSessionId]
      : null;
    let viewTitle = 'New chat';
    if (current.mainView !== 'session') viewTitle = VIEW_TITLES[current.mainView];
    else if (session) {
      viewTitle = chatDisplayTitle(session, current.chatMetadata[session.appSessionId]);
    }
    return {
      title: viewTitle,
      home: current.mainView === 'session' && !session,
      // New chat follows the active session's folder, as the sidebar's does.
      newChatCwd: resolveNewChatCwd(session, current.draftChat),
      activeTabId: current.tabStrip.activeTabId,
    };
  }, shallowEqual);

  const newChat = () => {
    dispatch({
      type: 'START_CHAT',
      cwd: newChatCwd,
      executionMode: newChatCwd ? 'worktree' : 'local',
    });
  };

  return (
    <header className="flex shrink-0 items-center pt-safe">
      <div className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2">
        {onOpenNav && (
          <Button
            variant="ghost"
            size="sm"
            icon={PanelLeft}
            aria-label="Open navigation"
            aria-expanded={navOpen}
            onClick={onOpenNav}
            className="touch-target"
          />
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={Plus}
          aria-label="New chat"
          onClick={newChat}
          className="touch-target"
        />
        {/* The new-chat home names itself; a visible "New chat" beside the
            plus would read as one labelled button. */}
        <h1 className="min-w-0 flex-1 truncate text-body-strong text-primary">
          <span className={home ? 'sr-only' : undefined}>{title}</span>
        </h1>
        <Button
          ref={menuButtonRef}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          aria-label="More"
          aria-expanded={menuOpen}
          onClick={() => {
            setMenuOpen((open) => !open);
          }}
          className="touch-target"
        />
      </div>
      <Menu
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        anchorRef={menuButtonRef}
        label="More"
        placement="bottom-end"
      >
        <Menu.Item
          icon={Search}
          onSelect={() => {
            dispatch({ type: 'OPEN_SIDEBAR_SEARCH' });
          }}
        >
          Search
        </Menu.Item>
        {onOpenContext && (
          <Menu.Item icon={ContextListIcon} onSelect={onOpenContext}>
            Context
          </Menu.Item>
        )}
        {onOpenUtility && (
          <Menu.Item icon={PanelRight} onSelect={onOpenUtility}>
            Tools
          </Menu.Item>
        )}
        <Menu.Item
          icon={Settings}
          onSelect={() => {
            dispatch({ type: 'TOGGLE_SETTINGS' });
          }}
        >
          Settings
        </Menu.Item>
        {/* A phone shows one tab at a time; the others stay a tap away. */}
        {tabs.length > 1 && (
          <>
            <Menu.Divider />
            <Menu.Label>Tabs</Menu.Label>
            {tabs.map((tab) => (
              <Menu.Item
                key={tab.id}
                checked={tab.id === activeTabId}
                onSelect={() => {
                  dispatch({ type: 'ACTIVATE_TAB', tabId: tab.id });
                }}
              >
                <span className="min-w-0 truncate">{tab.label}</span>
              </Menu.Item>
            ))}
          </>
        )}
      </Menu>
    </header>
  );
}
