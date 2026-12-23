import { X } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { formatChord } from '../../lib/shortcuts';

/** What a chat view knows about the tile it fills in a split tab. */
export interface TileChrome {
  id: string;
  focused: boolean;
  // Whether the tile touches the chat area's top and left edges, where the
  // window's drag row and controls sit.
  atTop: boolean;
  atLeft: boolean;
}

export function CloseTileButton({ tileId, title }: { tileId: string; title: string }) {
  const dispatch = useStoreDispatch();
  const chord = useStoreSelector((state) => state.shortcutBindings.closeTile);
  return (
    <button
      type="button"
      aria-label={`Close ${title}`}
      title={`Close tile (${formatChord(chord)})`}
      onClick={() => {
        dispatch({ type: 'CLOSE_TILE', tileId });
      }}
      className="-mr-1.5 flex size-control-sm shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-active hover:text-primary"
    >
      <X className="size-icon-sm" />
    </button>
  );
}
