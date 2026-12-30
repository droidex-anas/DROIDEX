import { useEffect, useRef, type PointerEvent } from 'react';
import type { MenuBarApi, MenuBarBotSize } from '../lib/desktopContract';

/** Any less is a press. */
const DRAG_FROM_PX = 3;

/** The panel's bottom edge: drag it to pull the chat down or push it back up, or press it. */
export function GrabHandle({
  panel,
  isTall,
  onSize,
}: {
  panel: MenuBarApi['panel'];
  isTall: boolean;
  onSize: (size: MenuBarBotSize) => Promise<unknown>;
}) {
  const drag = useRef<{ fromY: number; fromHeight: number; height: number } | null>(null);
  const dragged = useRef(false);
  const frame = useRef(0);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
    },
    [],
  );

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    if (event.button !== 0 || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { innerHeight } = window;
    drag.current = { fromY: event.screenY, fromHeight: innerHeight, height: innerHeight };
  };
  // The window grows under the pointer, so only its place on the screen says how far it went.
  const onPointerMove = ({ screenY }: PointerEvent) => {
    const { current } = drag;
    if (!current) return;
    const moved = screenY - current.fromY;
    if (!dragged.current && Math.abs(moved) < DRAG_FROM_PX) return;
    dragged.current = true;
    current.height = current.fromHeight + moved;
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      panel.drag(current.height);
    });
  };
  // Comes after both a release and a cancel.
  const onLostPointerCapture = () => {
    const { current } = drag;
    drag.current = null;
    if (!current || !dragged.current) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    panel.drag(current.height);
    void panel.settle();
  };

  return (
    <button
      type="button"
      aria-expanded={isTall}
      aria-label={isTall ? 'Show less of the chat' : 'Show more of the chat'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onLostPointerCapture={onLostPointerCapture}
      onClick={({ detail }) => {
        // Letting go of a drag clicks it too. A key's click has no detail.
        if (detail > 0 && dragged.current) return;
        void onSize(isTall ? 'compact' : 'expanded');
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        void onSize(event.key === 'ArrowDown' ? 'expanded' : 'compact');
      }}
      className="menu-bar-grip group flex h-control-sm w-full shrink-0 cursor-ns-resize touch-none items-center justify-center focus-visible:-outline-offset-2"
    >
      <span className="h-1 w-9 rounded-full transition-colors duration-quick ease-out" />
    </button>
  );
}
