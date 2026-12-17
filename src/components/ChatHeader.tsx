import { AutoFixPr } from './AutoFixPr';
import type { ChatPullRequest } from '../lib/chatMetadata';
import { Suspense } from 'react';
import { Square, ChevronRight } from '@droidex/icons';
import { Button } from './ui/Button';
import { TitleSweep } from './ui/TitleSweep';
import { Tooltip } from './ui/Tooltip';
import { ChatTitleMenu, type ChatTitleActions } from './ChatTitleMenu';
import { LazyAttachedChatsMenu } from '../lib/lazySurfaces';
import { CloseTileButton, type TileChrome } from '../features/tabs/TileChrome';
import { tileHandleProps } from '../features/tabs/tileDrag';

interface ChatHeaderSub {
  label: string;
  meta?: string;
  running: boolean;
  onBack: () => void;
  onStop?: () => void;
}

function ChatTitleText({ title, live }: { title: string; live: boolean }) {
  return (
    <TitleSweep
      title={title}
      className={`block truncate text-body-strong ${live ? 'shimmer-text' : 'text-primary'}`}
    />
  );
}

/**
 * The chat's name in its header: a crumb back to the chat that owns a child
 * session, the attached-chats menu once this chat has a canvas on screen, the
 * chat's own actions menu, or plain text.
 */
function HeaderTitle({
  title,
  live,
  sub,
  canvas,
  actions,
}: {
  title: string;
  live: boolean;
  sub: ChatHeaderSub | undefined;
  canvas: { appSessionId: string; canvasId: string } | undefined;
  actions: ChatTitleActions | undefined;
}) {
  if (sub)
    return (
      <Tooltip label="Back to primary session" className="min-w-0">
        <button
          type="button"
          aria-label={`Back to ${title}`}
          onClick={sub.onBack}
          className="truncate text-body-strong text-muted transition-colors hover:text-primary max-w-48"
        >
          {title}
        </button>
      </Tooltip>
    );
  if (canvas)
    return (
      <Suspense fallback={<ChatTitleText title={title} live={live} />}>
        <LazyAttachedChatsMenu
          appSessionId={canvas.appSessionId}
          canvasId={canvas.canvasId}
          title={title}
          live={live}
        />
      </Suspense>
    );
  if (actions) return <ChatTitleMenu title={title} live={live} actions={actions} />;
  return <ChatTitleText title={title} live={live} />;
}

export function ChatHeader({
  appSessionId,
  pr,
  title,
  live,
  sub,
  leadPx,
  trailPx,
  canvas,
  actions,
  tile,
}: {
  title: string;
  live: boolean;
  sub?: ChatHeaderSub;
  appSessionId?: string;
  pr?: ChatPullRequest;
  // Room left at the row's start for the window controls and the sidebar
  // toggle while the sidebar is collapsed.
  leadPx: number;
  // Room left at the row's end for the session controls floating over it.
  trailPx: number;
  // The chat's own canvas, which turns the title into its attached-chats menu.
  canvas?: { appSessionId: string; canvasId: string };
  // What the title's menu can do to this chat; without it the title is text.
  actions?: ChatTitleActions;
  // In a split tab the title is the tile's drag handle and close button.
  tile: TileChrome | undefined;
}) {
  return (
    <div
      // Only the top row of tiles is the window's drag row.
      data-electron-drag-region={tile && !tile.atTop ? undefined : true}
      className="shrink-0 flex items-center gap-2 h-9"
      style={{ paddingLeft: leadPx, paddingRight: trailPx }}
    >
      {/* The title's text starts on the content edge and its padding hangs into
          the gutter, where a tile's drag handle lights up on hover. */}
      <div
        {...(tile ? tileHandleProps(tile.id) : {})}
        className={`-ml-1 flex h-control-sm min-w-0 items-center gap-1.5 rounded-md px-2 ${
          tile
            ? 'no-drag cursor-grab transition-colors hover:bg-elevated active:cursor-grabbing'
            : ''
        } ${tile && !tile.focused ? 'opacity-60' : ''}`}
      >
        <HeaderTitle title={title} live={live} sub={sub} canvas={canvas} actions={actions} />
        {sub && (
          <>
            <ChevronRight className="size-icon-sm shrink-0 text-muted/50" />
            <span
              className={`truncate text-body-strong max-w-48 ${sub.running ? 'shimmer-text' : 'text-primary'}`}
            >
              {sub.label}
            </span>
            {sub.meta && <span className="shrink-0 text-caption text-muted">{sub.meta}</span>}
          </>
        )}
        {tile && <CloseTileButton tileId={tile.id} title={title} />}
      </div>
      {!sub && appSessionId && <AutoFixPr surface="header" appSessionId={appSessionId} pr={pr} />}
      {sub?.onStop && (
        <Button size="sm" icon={Square} onClick={sub.onStop} title="Stop child session">
          Stop
        </Button>
      )}
    </div>
  );
}
