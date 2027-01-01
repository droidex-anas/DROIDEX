// The panel is a window of its own, so the kit shows it as a page in a frame,
// and this stands in for the main process that sizes and shows that window.

import type {
  MenuBarApi,
  MenuBarBotSize,
  MenuBarPanelView,
  MenuBarPreference,
} from '../lib/desktopContract';
import { applyTheme, DEFAULT_THEME } from '../lib/theme';
import { initialState } from '../hooks/useStore';

export const PANEL_WIDTH_PX = 380;
export const PANEL_HEIGHT_PX: Record<MenuBarBotSize, number> = { compact: 340, expanded: 720 };

/** A frame showing the panel, which asks for its height with a `resize` message. */
export function samplePanelUrl(
  size: MenuBarBotSize,
  view: MenuBarPanelView,
  scheme: 'light' | 'dark',
): string {
  return `/bot-kit.html?${new URLSearchParams({ panel: view, size, scheme }).toString()}`;
}

/** The menu bar for the panel on this page, or null when this is the kit itself. */
export function samplePanel(): MenuBarApi | null {
  const asked = new URLSearchParams(window.location.search);
  const panel = asked.get('panel');
  if (!panel) return null;
  const scheme = asked.get('scheme') === 'light' ? 'light' : 'dark';
  Object.assign(initialState, { theme: { ...initialState.theme, ...DEFAULT_THEME[scheme] } });
  applyTheme(initialState.theme);

  const view: MenuBarPanelView = panel === 'peek' ? 'peek' : 'open';
  let preference: MenuBarPreference = {
    app: true,
    bot: true,
    botSize: asked.get('size') === 'expanded' ? 'expanded' : 'compact',
    botDropsDown: false,
  };
  let height = window.innerHeight;
  const preferenceHeard = new Set<(preference: MenuBarPreference) => void>();
  const viewHeard = new Set<(view: MenuBarPanelView) => void>();
  const heardBy = <Handler>(handlers: Set<Handler>) => {
    return (handler: Handler) => {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    };
  };
  const resize = (next: number) => {
    height = Math.min(PANEL_HEIGHT_PX.expanded, Math.max(PANEL_HEIGHT_PX.compact, next));
    window.parent.postMessage({ type: 'resize', height }, window.location.origin);
  };
  const setPreference = (patch: Partial<MenuBarPreference>) => {
    preference = { ...preference, ...patch };
    if (patch.botSize) resize(PANEL_HEIGHT_PX[patch.botSize]);
    for (const handler of preferenceHeard) handler(preference);
    return Promise.resolve(preference);
  };
  const say = (view: MenuBarPanelView) => {
    for (const handler of viewHeard) handler(view);
  };
  window.addEventListener('focus', () => {
    say('open');
  });
  return {
    preference: () => Promise.resolve(preference),
    setPreference,
    onPreference: heardBy(preferenceHeard),
    setChats: () => Promise.resolve(),
    onNewChat: () => () => undefined,
    takeNewChat: () => Promise.resolve(false),
    setBot: () => Promise.resolve(),
    followBot: () => Promise.resolve(null),
    onBotHandover: () => () => undefined,
    panel: {
      ready: () => Promise.resolve(),
      view: () => Promise.resolve(view),
      onView: heardBy(viewHeard),
      drag: resize,
      settle: async () => {
        const middle = (PANEL_HEIGHT_PX.compact + PANEL_HEIGHT_PX.expanded) / 2;
        await setPreference({ botSize: height > middle ? 'expanded' : 'compact' });
      },
      hold: () => undefined,
      makeRoom: (isNeeded) => {
        resize(PANEL_HEIGHT_PX[isNeeded ? 'expanded' : preference.botSize]);
      },
      close: () => {
        say('hidden');
        // It comes back by itself, or the page would have nothing left to show.
        window.setTimeout(say, 600, 'open');
        return Promise.resolve();
      },
      openInApp: (place) => {
        console.info('[bot-kit] Opens in DROIDEX:', place);
        return Promise.resolve();
      },
    },
  };
}
