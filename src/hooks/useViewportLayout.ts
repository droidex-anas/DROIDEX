import { useSyncExternalStore } from 'react';

// The one phone condition and the touch test. tailwind.config.js (`phone:`,
// `can-hover:`) and the media queries in src/index.css repeat these strings.
// A landscape phone is wide but short and cannot hover, so it is a phone too.
export const PHONE_QUERY = '(max-width: 639px), (hover: none) and (max-height: 500px)';
export const TOUCH_QUERY = '(hover: none)';

// One store per query, so React subscribes once rather than on every render.
function mediaQueryStore(query: string) {
  return {
    subscribe: (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => {
        list.removeEventListener('change', onChange);
      };
    },
    matches: () => window.matchMedia(query).matches,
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
