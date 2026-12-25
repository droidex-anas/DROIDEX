import { useSyncExternalStore } from 'react';

// The one phone condition and the touch test. tailwind.config.js (`phone:`,
// `can-hover:`) and the media queries in src/index.css repeat these strings.
// A landscape phone is wide but short and cannot hover, so it is a phone too.
export const PHONE_QUERY = '(max-width: 639px), (hover: none) and (max-height: 500px)';
export const TOUCH_QUERY = '(hover: none)';

// One store and one MediaQueryList per query: every transcript row reads these
// on each render, and matchMedia parses its query on every call.
function mediaQueryStore(query: string) {
  let list: MediaQueryList | undefined;
  const media = () => (list ??= window.matchMedia(query));
  return {
    subscribe: (onChange: () => void) => {
      const current = media();
      current.addEventListener('change', onChange);
      return () => {
        current.removeEventListener('change', onChange);
      };
    },
    matches: () => media().matches,
  };
}

const phoneStore = mediaQueryStore(PHONE_QUERY);
const touchStore = mediaQueryStore(TOUCH_QUERY);
const noMatch = () => false;

/**
 * `phone`: the window is phone-narrow, or a short touch screen (a phone in
 * landscape), so layouts take their phone arrangement. `touch`: the pointer cannot hover, so hover-only affordances
 * show at rest. The two are independent: a narrow desktop window is a phone
 * layout driven by a mouse.
 */
export function useViewportLayout(): { phone: boolean; touch: boolean } {
  const phone = useSyncExternalStore(phoneStore.subscribe, phoneStore.matches, noMatch);
  const touch = useSyncExternalStore(touchStore.subscribe, touchStore.matches, noMatch);
  return { phone, touch };
}
