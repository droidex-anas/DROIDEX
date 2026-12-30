import {
  CUSTOM_THEMES_STORAGE_KEY,
  loadCustomThemes,
  loadTheme,
  THEME_STORAGE_KEY,
  type ThemeConfig,
} from '../hooks/persistedThemePreferences';
import type { ThemePreset } from '../lib/theme';

/** Calls back with the theme and the custom ones when another window of the app saves a change. */
export function onThemeSavedElsewhere(
  follow: (theme: ThemeConfig, customThemes: ThemePreset[]) => void,
): () => void {
  const onStorage = ({ key }: StorageEvent) => {
    if (key !== THEME_STORAGE_KEY && key !== CUSTOM_THEMES_STORAGE_KEY) return;
    const customThemes = loadCustomThemes();
    follow(loadTheme(customThemes), customThemes);
  };
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
  };
}
