import { useEffect, type RefObject } from 'react';
import { FOCUSABLE_SELECTOR } from '../../lib/focusTrap';

/**
 * Focuses the first control of the popover holding `bodyRef`. The popover's own
 * focus scan runs before a lazy body mounts and leaves focus on the panel; focus
 * anywhere else means the user already moved it, so it is left alone.
 */
export function useLazyBodyFocus(bodyRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const panel = bodyRef.current?.closest('[role="dialog"]');
    if (!(panel instanceof HTMLElement) || document.activeElement !== panel) return;
    const first = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
      (element) => element.tabIndex >= 0,
    );
    first?.focus({ preventScroll: true });
  }, [bodyRef]);
}
