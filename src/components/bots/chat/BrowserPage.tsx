import { ExternalLink, Globe, RefreshCw } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { openExternal } from '../../../lib/onboarding';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { PanelHeader } from '../../ui/PanelHeader';
import { Tooltip } from '../../ui/Tooltip';
import { nameOf } from '../botView';
import { useBotUi } from './botUi';
import { handBackPage, takePage, useChatPage } from './pageControl';
import { PageView, usePageLoad } from './PageView';

/** The page the bot, or one of its agents, has open. It is live: you can use it too. */
export function BrowserPage({ chat, snapshot }: { chat: string; snapshot: BotSnapshot }) {
  const browser = useChatPage(chat);
  const load = usePageLoad(chat, browser?.browserSessionId);
  // One page shows at a time, so this one comes back when the window closes.
  const isBehind = useBotUi().pageWindow !== null;
  if (!browser) {
    return (
      <EmptyState
        icon={Globe}
        title="No page open"
        description="It shows here when it opens one."
      />
    );
  }
  const { url, userControl: holds = false } = browser;
  return (
    <>
      <PanelHeader
        field={
          <span className="min-w-0 flex-1 truncate text-body text-secondary">
            {url.replace(/^https?:\/\//, '')}
          </span>
        }
      >
        {!holds && (
          <Button
            size="sm"
            className="mr-1"
            onClick={() => {
              takePage(chat);
            }}
          >
            Take control
          </Button>
        )}
        <Tooltip label="Reload">
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            aria-label="Reload"
            onClick={load.reload}
          />
        </Tooltip>
        <Tooltip label="Open in your browser">
          <Button
            variant="ghost"
            size="sm"
            icon={ExternalLink}
            aria-label="Open in your browser"
            onClick={() => {
              void openExternal(url);
            }}
          />
        </Tooltip>
      </PanelHeader>
      {holds && (
        <div
          role="status"
          className="mx-2 mb-2 flex shrink-0 items-center gap-3 rounded-lg bg-elevated py-2 pl-3.5 pr-2"
        >
          <p className="min-w-0 flex-1 text-pretty text-body text-secondary">
            <span className="text-body-strong text-primary">You have this page.</span>{' '}
            {chat === snapshot.home.activeAppSessionId ? nameOf(snapshot) : 'The agent'} can’t see
            or use it until you hand it back.
          </p>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              handBackPage(chat);
            }}
          >
            Hand back
          </Button>
        </div>
      )}
      {!isBehind && <PageView browser={browser} load={load} />}
    </>
  );
}
