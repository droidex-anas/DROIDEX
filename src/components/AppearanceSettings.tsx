// Appearance, from what people change most to least: the scheme and theme, text,
// the window, and what a new chat shows. A colour edited by hand becomes an
// unsaved custom look until it is saved as a theme.

import { Monitor, Moon, Sun } from '@droidex/icons';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import type { ThemeConfig } from '../hooks/persistedThemePreferences';
import {
  applyTheme,
  CHAT_FONT_SIZE_MAX_PX,
  CHAT_FONT_SIZE_MIN_PX,
  CODE_FONT_SIZE_MAX_PX,
  CODE_FONT_SIZE_MIN_PX,
  DEFAULT_THEME,
  findPreset,
  resolveScheme,
  resolveVariant,
  UI_FONTS,
  UI_FONT_SIZE_MAX_PX,
  UI_FONT_SIZE_MIN_PX,
  type ThemeMode,
} from '../lib/theme';
import { NewChatLookSettings } from '../features/new-chat/NewChatLookSettings';
import { PreviewCard, SettingRow } from './settingsKit';
import { PageHeader } from './ui/Page';
import { SegmentedControl } from './ui/SegmentedControl';
import { Select } from './ui/Select';
import { ThemePresetCard } from './ThemePresetCard';
import { SchemePreview } from './ThemePreview';
import { Switch } from './Switch';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

const SPACINGS = [
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'roomy', label: 'Roomy' },
] as const;

const APP_ICON_MODES = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
] as const;

function SliderRow({
  label,
  description,
  value,
  min,
  max,
  onChange,
  suffix = '',
}: {
  label: string;
  description: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  suffix?: string;
}) {
  return (
    <SettingRow label={label} description={description}>
      {/* As wide as a select, so every control on the page starts on one line. */}
      <div className="flex w-52 shrink-0 items-center gap-2 phone:w-full">
        <input
          type="range"
          min={min}
          max={max}
          value={value}
          aria-label={label}
          onChange={(e) => {
            onChange(Number(e.target.value));
          }}
          className="h-1 min-w-0 flex-1 cursor-pointer rounded-full"
          style={{ accentColor: 'var(--accent)' }}
        />
        <span className="w-8 text-right text-caption tabular-nums text-muted">
          {value}
          {suffix}
        </span>
      </div>
    </SettingRow>
  );
}

/* ── appearance content ── */
export function AppearanceSection({ found }: { found: readonly string[] }) {
  const dispatch = useStoreDispatch();
  const { theme, customThemes } = useStoreSelector(
    (state) => ({ theme: state.theme, customThemes: state.customThemes }),
    shallowEqual,
  );

  const activePreset = findPreset(theme.presetId, customThemes);
  // Palette behind the scheme cards: the active preset, or the default when
  // the current colors are hand-edited and match no preset.
  const previewPreset = activePreset ?? DEFAULT_THEME;
  const resolvedScheme = resolveScheme(theme.mode);

  const updateTheme = (patch: Partial<ThemeConfig>) => {
    dispatch({ type: 'SET_THEME', theme: patch });
    applyTheme({ ...theme, ...patch });
  };

  // Switching scheme re-resolves the active preset's other variant; hand-edited
  // (custom) colors have no second variant, so they stay as they are.
  const selectScheme = (mode: ThemeMode) => {
    updateTheme({ mode, ...(activePreset ? resolveVariant(activePreset, mode) : {}) });
  };

  const schemes = [
    { mode: 'system' as const, label: 'System', icon: Monitor },
    { mode: 'light' as const, label: 'Light', icon: Sun },
    { mode: 'dark' as const, label: 'Dark', icon: Moon },
  ];

  return (
    <div>
      <PageHeader
        title="Appearance"
        description="Choose how DROIDEX looks. Use a built-in theme or make your own."
      />

      <SectionHeader title="Color scheme" />
      <div className="mb-8 grid grid-cols-3 gap-3">
        {schemes.map(({ mode, label }) => (
          <PreviewCard
            key={mode}
            label={label}
            active={theme.mode === mode}
            onClick={() => {
              selectScheme(mode);
            }}
          >
            <SchemePreview preset={previewPreset} scheme={mode} />
          </PreviewCard>
        ))}
      </div>

      <SectionHeader title="Theme" />
      <ThemePresetCard resolvedScheme={resolvedScheme} found={found} />

      <SectionHeader title="Text" />
      <Card className="mb-8">
        <SettingRow label="UI font" description="The whole app. Your system's own by default.">
          <Select
            label="UI font"
            value={theme.uiFont}
            options={UI_FONTS.map((f) => ({ value: f.id, label: f.label }))}
            onChange={(v) => {
              updateTheme({ uiFont: v });
            }}
          />
        </SettingRow>
        <SliderRow
          label="UI font size"
          description="Sidebar, menus, buttons and settings"
          value={theme.uiFontSize}
          min={UI_FONT_SIZE_MIN_PX}
          max={UI_FONT_SIZE_MAX_PX}
          onChange={(v) => {
            updateTheme({ uiFontSize: v });
          }}
          suffix="px"
        />
        <SliderRow
          label="Chat font size"
          description="Messages, the composer and documents"
          value={theme.chatFontSize}
          min={CHAT_FONT_SIZE_MIN_PX}
          max={CHAT_FONT_SIZE_MAX_PX}
          onChange={(v) => {
            updateTheme({ chatFontSize: v });
          }}
          suffix="px"
        />
        <SliderRow
          label="Code font size"
          description="Code in chats, files and diffs"
          value={theme.codeFontSize}
          min={CODE_FONT_SIZE_MIN_PX}
          max={CODE_FONT_SIZE_MAX_PX}
          onChange={(v) => {
            updateTheme({ codeFontSize: v });
          }}
          suffix="px"
        />
      </Card>

      <SectionHeader title="Window" />
      <Card className="mb-8">
        <SettingRow label="Spacing" description="Rows, buttons and icons, at any font size">
          <SegmentedControl
            size="md"
            label="Spacing"
            options={SPACINGS}
            value={theme.spacing}
            onChange={(spacing) => {
              updateTheme({ spacing });
            }}
          />
        </SettingRow>
        <SliderRow
          label="Contrast"
          description="How far text and surfaces stand apart"
          value={theme.contrast}
          min={40}
          max={100}
          onChange={(v) => {
            updateTheme({ contrast: v });
          }}
        />
        <SettingRow
          label="Translucent sidebar"
          description="Lets what is behind the window show through"
        >
          <Switch
            label="Translucent sidebar"
            checked={theme.translucentSidebar}
            onChange={(v) => {
              updateTheme({ translucentSidebar: v });
            }}
          />
        </SettingRow>
        <SettingRow label="App icon" description="The DROIDEX icon in the Dock">
          <SegmentedControl
            size="md"
            label="App icon"
            options={APP_ICON_MODES}
            value={theme.appIconMode}
            onChange={(appIconMode) => {
              updateTheme({ appIconMode });
            }}
          />
        </SettingRow>
      </Card>

      <NewChatLookSettings />
    </div>
  );
}
