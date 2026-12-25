import { useMemo, useRef, useState, type ReactNode } from 'react';
import { openBrowser } from '../../../lib/commands';
import { isDesktop } from '../../../lib/desktop';
import { openExternal } from '../../../lib/onboarding';
import {
  AppLinkContext,
  ChatGitHubRepoContext,
  LinkActionsContext,
  LinkMenu,
  type LinkActions,
  type LinkMenuState,
} from '../../linkActions';
import { BotTag } from './BotTag';
import { showPage } from './botUi';

const isWebPage = (url: string) => /^https?:\/\//i.test(url);

/**
 * What the bot links to: a page opens in its own browser beside the chat, where
 * ⌘-click still opens yours, and a job, file, chat or Project where it lives.
 */
export function BotLinks({
  chat,
  children,
}: {
  /** The chat its browser belongs to, once it has one. */
  chat: string | undefined;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<LinkMenuState | null>(null);
  const link = useRef<HTMLElement | null>(null);
  const actions = useMemo<LinkActions>(() => {
    const openBeside = (url: string) => {
      if (!chat) {
        void openExternal(url);
        return;
      }
      openBrowser({ appSessionId: chat, url });
      showPage({ kind: 'browser', chat });
    };
    return {
      opensInApp: (url) => isDesktop() && chat !== undefined && isWebPage(url),
      openLink: openBeside,
      openInAppBrowser: openBeside,
      openMenu: (element, point, url) => {
        link.current = element;
        setMenu({ point, url });
      },
    };
  }, [chat]);

  return (
    <LinkActionsContext.Provider value={actions}>
      {/* It works in many repositories, so a bare "#826" names no one pull request. */}
      <ChatGitHubRepoContext.Provider value={null}>
        <AppLinkContext.Provider value={BotTag}>{children}</AppLinkContext.Provider>
      </ChatGitHubRepoContext.Provider>
      <LinkMenu
        menu={menu}
        anchorRef={link}
        inApp={menu !== null && actions.opensInApp(menu.url)}
        onOpenInApp={actions.openInAppBrowser}
        onClose={() => {
          setMenu(null);
        }}
      />
    </LinkActionsContext.Provider>
  );
}
