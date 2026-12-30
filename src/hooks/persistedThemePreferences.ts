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
  normalizeUiSpacing,
  parseCustomThemes,
  resolveVariant,
  type ThemeColors,
  type ThemePreset,
  type UiSpacing,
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
  spacing: UiSpacing;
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
  spacing: 'comfortable',
  codeFontSize: CODE_FONT_SIZE_BASE_PX,
  translucentSidebar: false,
  diffStyle: 'soft',
  contrast: 100,
};

export const THEME_STORAGE_KEY = 'droid-theme';
const FONT_DEFAULT_MOVED_KEY = 'droid-ui-font-default-13';
export const CUSTOM_THEMES_STORAGE_KEY = 'droid-theme-presets';

function normalizeDiffStyle(value: unknown): DiffStyle {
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
  moveOldDefaultFontSize(saved);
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
    spacing: normalizeUiSpacing(saved.spacing),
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

// v1.7.15 moved the default UI size from 14px to 13px. A 14 saved before then
// is almost always the old default written back, so the first load moves it to
// 13 and saves that. The flag is set on that first load whatever the size, so a
// 14 chosen afterwards stays. Remove after v1.9.
function moveOldDefaultFontSize(saved: Record<string, unknown> | null): void {
  const storage = getLocalStorage();
  if (!storage || storage.getItem(FONT_DEFAULT_MOVED_KEY)) return;
  try {
    if (saved?.uiFontSize === 14) {
      saved.uiFontSize = UI_FONT_SIZE_DEFAULT_PX;
      storage.setItem(THEME_STORAGE_KEY, JSON.stringify(saved));
    }
    storage.setItem(FONT_DEFAULT_MOVED_KEY, '1');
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
