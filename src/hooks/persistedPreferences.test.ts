import test from 'node:test';
import assert from 'node:assert/strict';
import { UI_FONT_SIZE_DEFAULT_PX, type ThemePreset } from '../lib/theme';
import { loadTheme, persistCustomThemes } from './persistedThemePreferences';
import { loadHarnessModels } from './persistedUiPreferences';
import { withFailingLocalStorage, withLocalStorageMap } from '../test/localStorage';

const CUSTOM_PRESET: ThemePreset = {
  id: 'custom-test',
  name: 'Test',
  light: { bg: '#f0f0f0', fg: '#101010', surface: '#ffffff', border: '#dddddd', accent: '#181818' },
  dark: { bg: '#101010', fg: '#f0f0f0', surface: '#181818', border: '#282828', accent: '#e8e8e8' },
};

test('loadTheme keeps hand-edited colors, defaults unreadable fields, and resolves a lost preset', () => {
  const colors = { ...CUSTOM_PRESET.dark, accent: '#123456' };
  withLocalStorageMap(
    {
      'droid-theme': JSON.stringify({
        ...colors,
        presetId: 'custom',
        mode: 'light',
        uiFontSize: '',
      }),
    },
    () => {
      const { bg, fg, surface, border, accent, mode, uiFontSize } = loadTheme([]);
      assert.deepEqual({ bg, fg, surface, border, accent }, colors);
      assert.equal(mode, 'light');
      assert.equal(uiFontSize, UI_FONT_SIZE_DEFAULT_PX);
    },
  );
  withLocalStorageMap(
    { 'droid-theme': JSON.stringify({ ...CUSTOM_PRESET.dark, presetId: '' }) },
    () => {
      assert.equal(loadTheme([CUSTOM_PRESET]).presetId, 'custom-test');
    },
  );
});

// A failed write must reach the handler (throw) instead of being swallowed,
// so the UI can keep state untouched and show a retryable error.
test('persistCustomThemes propagates storage failure instead of faking success', () => {
  withFailingLocalStorage(() => {
    assert.throws(() => persistCustomThemes([CUSTOM_PRESET]));
  });
});

test('a Claude default saved on the old ultra level becomes xhigh with Ultracode', () => {
  withLocalStorageMap(
    {
      'droid-harness-models-v1': JSON.stringify({
        claude: { modelId: 'claude-opus-5-6', reasoning: 'ultra' },
        codex: { reasoning: 'ultra' },
      }),
    },
    () => {
      const { claude, codex } = loadHarnessModels();
      assert.deepEqual(claude, {
        modelId: 'claude-opus-5-6',
        reasoning: 'xhigh',
        ultracode: true,
      });
      assert.deepEqual(codex, { reasoning: 'ultra' });
    },
  );
});
