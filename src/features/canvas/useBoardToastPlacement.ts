// While a board is on screen, the app's toast stack (.toast-stack in index.css)
// stands in the board's bottom-right corner rather than the window's: clear of
// a panel docked over the board, and under fitted frames, since Fit leaves 72px
// below them. Where the zoom bar, the toolbar or an armed tool's options above
// it would meet the stack, it stands above them instead.

import { useEffect, type RefObject } from 'react';
import { TOAST_WIDTH_PX } from '../../components/ui/Toaster';

/** The stack's distance from the board's edges, the one it keeps from the window's. */
const EDGE_PX = 16;
/** What the stack leaves between itself and a control on the board's bottom row. */
const GAP_PX = 8;
const BOTTOM_ROW = '.canvas-zoom, .canvas-toolbar, .canvas-tool-options';

export function useBoardToastPlacement(
  board: RefObject<HTMLElement | null>,
  /** Screen pixels along the board's right edge that a docked panel covers. */
  rightInset: number,
  /** The armed tool's options come and go above the toolbar, so the row is measured again. */
  toolOptionsShown: boolean,
) {
  useEffect(() => {
    const root = board.current;
    if (!root) return undefined;
    const page = document.documentElement;
    const controls = root.querySelectorAll<HTMLElement>(BOTTOM_ROW);
    const place = () => {
      const box = root.getBoundingClientRect();
      const stackLeft = box.width - rightInset - EDGE_PX - TOAST_WIDTH_PX;
      let lift = EDGE_PX;
      for (const control of controls) {
        const rect = control.getBoundingClientRect();
        if (rect.right - box.left + GAP_PX > stackLeft) {
          lift = Math.max(lift, box.bottom - rect.top + GAP_PX);
        }
      }
      const right = page.clientWidth - box.right + rightInset + EDGE_PX;
      const bottom = page.clientHeight - box.bottom + lift;
      page.style.setProperty('--board-toasts-right', `${String(right)}px`);
      page.style.setProperty('--board-toasts-bottom', `${String(bottom)}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(root);
    // A tool coming or going changes a bar's width, and the bars beside it move, with no resize of the board.
    for (const control of controls) observer.observe(control);
    return () => {
      observer.disconnect();
      page.style.removeProperty('--board-toasts-right');
      page.style.removeProperty('--board-toasts-bottom');
    };
  }, [board, rightInset, toolOptionsShown]);
}
