import { Suspense } from 'react';
import { TitleSweep } from './ui/TitleSweep';
import { ChatTitleMenu, type ChatTitleActions } from './ChatTitleMenu';
import { LazyAttachedChatsMenu } from '../lib/lazySurfaces';
import { CloseTileButton, type TileChrome } from '../features/tabs/TileChrome';
import { tileHandleProps } from '../features/tabs/tileDrag';

function ChatTitleText({ title, live }: { title: string; live: boolean }) {
  return (
    <TitleSweep
      title={title}
      className={`block truncate text-body-strong ${live ? 'shimmer-text' : 'text-primary'}`}
    />
  );
}

/**
 * The chat's name in its header: the attached-chats menu once this chat has a
 * canvas on screen, the chat's own actions menu, or plain text.
 */
function HeaderTitle({
  title,
  live,
  canvas,
  actions,
}: {
  title: string;
  live: boolean;
  canvas: { appSessionId: string; canvasId: string } | undefined;
  actions: ChatTitleActions | undefined;
}) {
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
  title,
  live,
  leadPx,
  trailPx,
  canvas,
  actions,
  tile,
}: {
  title: string;
  live: boolean;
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
      className="window-strip flex items-center gap-2"
      style={{ paddingLeft: leadPx, paddingRight: trailPx }}
    >
      {/* The title's text starts on the content edge and its padding hangs into
          the gutter, where a tile's drag handle lights up on hover. A chat named
          after its whole first prompt still reads as a name, not a line of text. */}
      <div
        {...(tile ? tileHandleProps(tile.id) : {})}
        className={`-ml-1 flex h-control-md min-w-0 max-w-sm items-center gap-1.5 rounded-md px-2 ${
          tile
            ? 'no-drag cursor-grab transition-colors hover:bg-elevated active:cursor-grabbing'
            : ''
        } ${tile && !tile.focused ? 'opacity-60' : ''}`}
      >
        <HeaderTitle title={title} live={live} canvas={canvas} actions={actions} />
        {tile && <CloseTileButton tileId={tile.id} title={title} />}
      </div>
    </div>
  );
}
