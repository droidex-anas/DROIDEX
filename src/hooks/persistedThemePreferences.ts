import { normalizeAppIconMode, type AppIconMode } from '../lib/appIcon';
import {
  CODE_FONT_SIZE_BASE_PX,
  DEFAULT_THEME,
  DEFAULT_THEME_ID,
  UI_FONT_SIZE_DEFAULT_PX,
  detectPresetId,
  findPreset,
  isHexColor,
  normalizeChatFontSize,
  normalizeCodeFontSize,
  normalizeUiFontSize,
  parseCustomThemes,
  resolveVariant,
  type ThemeColors,
  type ThemePreset,
} from '../lib/theme';
import { getLocalStorage } from '../lib/localStorage';

export type DiffStyle = 'soft' | 'focused';

export interface ThemeConfig {
  mode: 'dark' | 'light' | 'system';
  appIconMode: AppIconMode;
  // The preset the flattened colors came from: a built-in/custom theme id, or
  // 'custom' when the colors were edited by hand and match no preset.
  presetId: string;
  accent: string;
  bg: string;
  fg: string;
  surface: string;
  border: string;
  uiFont: string;
  uiFontSize: number;
  chatFontSize: number;
  codeFontSize: number;
  translucentSidebar: boolean;
  diffStyle: DiffStyle;
  contrast: number;
}

const defaultTheme: ThemeConfig = {
  mode: 'dark',
  appIconMode: 'system',
  presetId: DEFAULT_THEME_ID,
  ...DEFAULT_THEME.dark,
  uiFont: 'system',
  uiFontSize: UI_FONT_SIZE_DEFAULT_PX,
  chatFontSize: normalizeChatFontSize(undefined, UI_FONT_SIZE_DEFAULT_PX),
  codeFontSize: CODE_FONT_SIZE_BASE_PX,
  translucentSidebar: false,
  diffStyle: 'soft',
  contrast: 100,
};

const THEME_STORAGE_KEY = 'droid-theme';
const FONT_DEFAULT_MOVED_KEY = 'droid-ui-font-default-13';
const UI_SIZE_MOVED_KEY = 'droid-ui-font-is-row-size';
const CUSTOM_THEMES_STORAGE_KEY = 'droid-theme-presets';

export function normalizeDiffStyle(value: unknown): DiffStyle {
  return value === 'focused' ? 'focused' : 'soft';
}

export function loadCustomThemes(): ThemePreset[] {
  try {
    const raw = getLocalStorage()?.getItem(CUSTOM_THEMES_STORAGE_KEY);
    return raw ? parseCustomThemes(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

// Unlike the rest of the store, custom themes are saved by the dispatching
// handler (ThemePresetCard) before it dispatches, so a failed write (quota,
// restricted storage) leaves state untouched and shows a retryable error.
// Throws on failure; callers must catch.
export function persistCustomThemes(presets: ThemePreset[]): void {
  getLocalStorage()?.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(presets));
}

function readSavedTheme(): Record<string, unknown> | null {
  try {
    const saved: unknown = JSON.parse(getLocalStorage()?.getItem(THEME_STORAGE_KEY) ?? 'null');
    return saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// A field this version cannot read falls back to its default; a record that is
// not an object at all falls back to the default theme.
export function loadTheme(customThemes: ThemePreset[]): ThemeConfig {
  const saved = readSavedTheme();
  moveOldUiFontSize(saved);
  if (!saved) return defaultTheme;
  const colors: ThemeColors = {
    bg: savedColor(saved, 'bg'),
    fg: savedColor(saved, 'fg'),
    surface: savedColor(saved, 'surface'),
    border: savedColor(saved, 'border'),
    accent: savedColor(saved, 'accent'),
  };
  const uiFontSize = normalizeUiFontSize(saved.uiFontSize);
  const theme: ThemeConfig = {
    mode: saved.mode === 'light' || saved.mode === 'system' ? saved.mode : 'dark',
    appIconMode: normalizeAppIconMode(saved.appIconMode),
    // A theme saved without a preset is matched to one by its colors.
    presetId:
      typeof saved.presetId === 'string' && saved.presetId
        ? saved.presetId
        : detectPresetId(colors, customThemes),
    ...colors,
    uiFont: typeof saved.uiFont === 'string' ? saved.uiFont : defaultTheme.uiFont,
    uiFontSize,
    chatFontSize: normalizeChatFontSize(saved.chatFontSize, uiFontSize),
    codeFontSize: normalizeCodeFontSize(saved.codeFontSize),
    translucentSidebar:
      typeof saved.translucentSidebar === 'boolean'
        ? saved.translucentSidebar
        : defaultTheme.translucentSidebar,
    diffStyle: normalizeDiffStyle(saved.diffStyle),
    contrast: typeof saved.contrast === 'number' ? saved.contrast : defaultTheme.contrast,
  };
  // The preset owns its colors; the flattened copy is only a cache. Re-reading
  // it means a retuned preset reaches themes saved before the change.
  const preset = findPreset(theme.presetId, customThemes);
  return preset ? { ...theme, ...resolveVariant(preset, theme.mode) } : theme;
}

// v1.7.19 made the UI size the size of a row's text, one more than the same
// number drew before, so a saved size steps down once to look as it did; 12
// was the smallest and stays. A 14 from before v1.7.15 is the default of that
// time written back, so it takes today's. The flag is set on the first load
// whatever the size, so a size chosen afterwards stays. Remove after v1.9.
function moveOldUiFontSize(saved: Record<string, unknown> | null): void {
  const storage = getLocalStorage();
  if (!storage || storage.getItem(UI_SIZE_MOVED_KEY)) return;
  try {
    const size = saved?.uiFontSize;
    if (saved && typeof size === 'number' && size >= 13) {
      const oldDefault = size === 14 && !storage.getItem(FONT_DEFAULT_MOVED_KEY);
      saved.uiFontSize = oldDefault ? UI_FONT_SIZE_DEFAULT_PX : size - 1;
      storage.setItem(THEME_STORAGE_KEY, JSON.stringify(saved));
    }
    storage.setItem(UI_SIZE_MOVED_KEY, '1');
  } catch {
    // Storage refused the write; the next load tries again.
  }
}

function savedColor(saved: Record<string, unknown>, key: keyof ThemeColors): string {
  const value = saved[key];
  return isHexColor(value) ? value : DEFAULT_THEME.dark[key];
}

export function persistTheme(theme: ThemeConfig): void {
  try {
    getLocalStorage()?.setItem(THEME_STORAGE_KEY, JSON.stringify(theme));
  } catch {
    /* ignore */
  }
}
