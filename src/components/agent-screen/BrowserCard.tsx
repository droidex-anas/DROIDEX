import { useContext } from 'react';
import { Browser } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useBrowserHost } from '../../lib/browserHost';
import { browserPageOf, browserStepLabel, isWholeUrl } from '../../lib/browserTools';
import { describeLink } from '../../lib/linkPresentation';
import { hasNativeBrowser } from '../../lib/nativeBrowser';
import { openExternal } from '../../lib/onboarding';
import { toast } from '../../lib/toast';
import type { TranscriptEvent } from '@droidex/protocol';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { LinkBadge } from '../transcript/LinkBadge';
import { BrowserScreen } from './BrowserScreen';
import { ScreenCard, ScreenMark, ScreenMenu } from './ScreenCard';
import { ScreenPlace } from './screenPlace';

/**
 * The page a turn worked on in the chat's browser, as one card in the
 * transcript. It names the page, opens it in the Browser pane, and while the
 * agent is on the page its second line says what the agent is doing there.
 * Completed turns keep this page reference just below their final response.
 * The live page is on the card's screen, unless the pane already shows it.
 */
export default function BrowserCard({
  events,
  working,
  ended,
}: {
  /** The turn's browser calls and their results, in order. */
  events: TranscriptEvent[];
  /** The card's turn is still running. */
  working: boolean;
  /** A later turn has begun, so the live page is no longer this card's. */
  ended: boolean;
}) {
  const dispatch = useStoreDispatch();
  const { openPage } = useContext(ScreenPlace);
  // The Browser pane is the one of the chat on screen, so only that chat's cards open it.
  const appSessionId = events.at(0)?.appSessionId;
  const inActiveChat = useStoreSelector(
    (state) => appSessionId !== undefined && state.activeAppSessionId === appSessionId,
  );
  const browser = useStoreSelector((state) =>
    appSessionId && appSessionId in state.browsers ? state.browsers[appSessionId] : undefined,
  );
  const inPane = useBrowserHost().slot?.browserSessionId === browser?.browserSessionId;
  const { page, link, title, site, doing } = cardText(events, working);

  return (
    <ScreenCard
      mark={
        <ScreenMark>
          {link ? (
            <LinkBadge key={link.host} link={link} className="size-icon-md" />
          ) : (
            <Browser aria-hidden className="size-icon-md" />
          )}
        </ScreenMark>
      }
      title={title}
      detail={site}
      doing={doing}
      working={working}
      actions={
        <>
          {appSessionId && (openPage !== undefined || inActiveChat) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (openPage) openPage(appSessionId);
                else dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'browser' });
              }}
            >
              Open
            </Button>
          )}
          {page && !page.pending && isWholeUrl(page.url) && <PageMenu url={page.url} />}
        </>
      }
      screen={
        browser && !ended && !inPane && hasNativeBrowser() ? (
          <BrowserScreen key={browser.browserSessionId} browser={browser} />
        ) : undefined
      }
    />
  );
}

// What the card says: the page's name, its site, and what the agent is doing
// on it right now. A page the transcript no longer names reads as "Browser page".
function cardText(events: TranscriptEvent[], working: boolean) {
  const page = browserPageOf(events);
  const link = page ? describeLink(page.url) : null;
  const host = link?.host.replace(/^www\./, '');
  return {
    page,
    link,
    title: page?.title ?? host ?? 'Browser page',
    site: host ? `${host} · Browser` : 'Browser',
    doing: working ? browserStepLabel(events) : null,
  };
}

function PageMenu({ url }: { url: string }) {
  return (
    <ScreenMenu label="Page options">
      <Menu.Item
        onSelect={() => {
          void openExternal(url);
        }}
      >
        Open in default browser
      </Menu.Item>
      <Menu.Divider />
      <Menu.Item
        onSelect={() => {
          void navigator.clipboard
            .writeText(url)
            .then(() => toast.success('Link copied'))
            .catch(() => toast.error('Could not copy to the clipboard.'));
        }}
      >
        Copy link
      </Menu.Item>
    </ScreenMenu>
  );
}
