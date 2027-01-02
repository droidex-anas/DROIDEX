import { useStoreDispatch } from '../../hooks/useStore';
import { TOUCH_QUERY } from '../../hooks/useViewportLayout';

/** Opens a teammate's conversation with the cursor in its message box. */
export function useWriteTo(): (teammateId: string) => void {
  const dispatch = useStoreDispatch();
  return (teammateId) => {
    dispatch({ type: 'OPEN_TEAMMATES', teammateId });
    // A finger asks for the on-screen keyboard itself.
    if (window.matchMedia(TOUCH_QUERY).matches) return;
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>('[aria-label^="Conversation with"] [role="textbox"]')
        ?.focus();
    });
  };
}
