import { loadCustomThemes, loadTheme } from '../../src/hooks/persistedThemePreferences';
import { applyTheme, BUILT_IN_THEMES, normalizeChatFontSize } from '../../src/lib/theme';
import { LAST_HANDLE_KEY } from './deviceStore';

const UI_FONT_SIZE_PX = 15;

export const lightScheme = window.matchMedia('(prefers-color-scheme: light)');

/** The default DROIDEX look in the system's current scheme, for screens outside the app. */
export function applySystemTheme(): void {
  const colors = lightScheme.matches ? BUILT_IN_THEMES[0].light : BUILT_IN_THEMES[0].dark;
  applyTheme({
    ...colors,
    diffStyle: 'soft',
    uiFont: 'system',
    uiFontSize: UI_FONT_SIZE_PX,
    chatFontSize: normalizeChatFontSize(undefined, UI_FONT_SIZE_PX),
    spacing: 'comfortable',
    codeFontSize: 13,
    translucentSidebar: false,
    contrast: 100,
  });
}

/**
 * The theme this browser last opened the laptop's app with, so the screens
 * shown while reconnecting look like the app they open into. A browser that
 * has never been let in keeps the system look.
 */
export function applyLaptopTheme(handle: string): void {
  if (localStorage.getItem(LAST_HANDLE_KEY) !== handle) return;
  const theme = loadTheme(loadCustomThemes());
  applyTheme(theme);
}
