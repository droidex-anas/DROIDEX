import { useEffect, type RefObject } from 'react';

/**
 * Closes a menu over the page when the user goes to the page. A click there
 * lands in its own document, where the menu's outside press cannot see it; it
 * only shows here as the focus moving into the page.
 */
export function useCloseForPage(
  open: boolean,
  close: () => void,
  menuRef: RefObject<HTMLElement | null>,
  buttonRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const onAway = (event: FocusEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      close();
    };
    window.addEventListener('focusin', onAway);
    return () => {
      window.removeEventListener('focusin', onAway);
    };
  }, [open, close, menuRef, buttonRef]);
}
