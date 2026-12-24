import test from 'node:test';
import assert from 'node:assert/strict';
import { UI_FONT_SIZE_DEFAULT_PX, type ThemePreset } from '../lib/theme';
import { loadTheme, persistCustomThemes } from './persistedThemePreferences';
import { loadAgentConfig, loadHarnessModels, sanitizeAgentConfig } from './persistedUiPreferences';
import type { ModelInfo } from '@droidex/protocol';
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

test('malformed agent config sanitizes to defaults', () => {
  withLocalStorageMap(
    {
      'droid-agent-config-v2': JSON.stringify({
        worker: null,
        validator: { modelId: '', reasoning: 'high' },
      }),
    },
    () => {
      assert.deepEqual(loadAgentConfig(), {
        worker: { modelId: undefined, reasoning: 'medium' },
        validator: { modelId: undefined, reasoning: 'high' },
      });
    },
  );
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

test('loadHarnessModels restores current per-harness defaults', () => {
  const stored = {
    droid: { modelId: 'model-a', reasoning: 'low' },
    claude: { modelId: 'model-b', reasoning: 'high' },
    codex: {},
    devin: { modelId: 'swe-1-6-fast' },
  };
  withLocalStorageMap(
    {
      'droid-harness-models-v1': JSON.stringify(stored),
    },
    () => {
      assert.deepEqual(loadHarnessModels(), { ...stored, opencode: {} });
    },
  );
});

test('sanitizeAgentConfig drops unknown models and coerces unsupported reasoning', () => {
  const models: ModelInfo[] = [
    {
      id: 'model-a',
      displayName: 'Model A',
      isCustom: false,
      supportedReasoningEfforts: ['low', 'high'],
      defaultReasoningEffort: 'low',
    },
  ];
  const config = {
    worker: { modelId: 'missing', reasoning: 'medium' as const },
    validator: { modelId: 'model-a', reasoning: 'max' as const },
  };
  assert.deepEqual(sanitizeAgentConfig(config, models), {
    worker: { modelId: undefined, reasoning: 'medium' },
    validator: { modelId: 'model-a', reasoning: 'low' },
  });
});

test('a saved UI size steps down once to look as it did, while a later choice stays', () => {
  const assertMoves = (from: number, flags: Record<string, string>, ui: number, chat: number) => {
    const saved = { 'droid-theme': JSON.stringify({ uiFontSize: from }), ...flags };
    withLocalStorageMap(saved, () => {
      for (const { uiFontSize, chatFontSize } of [loadTheme([]), loadTheme([])]) {
        assert.deepEqual([uiFontSize, chatFontSize], [ui, chat], `from ${String(from)}`);
      }
    });
  };
  const since1715 = { 'droid-ui-font-default-13': '1' };
  assertMoves(13, since1715, 12, 14);
  assertMoves(12, since1715, 12, 14);
  assertMoves(16, since1715, 15, 17);
  // The default from before v1.7.15, written back.
  assertMoves(14, {}, UI_FONT_SIZE_DEFAULT_PX, 14);
  const fresh = new Map<string, string>();
  withLocalStorageMap(fresh, () => {
    loadTheme([]);
    fresh.set('droid-theme', JSON.stringify({ uiFontSize: 14 }));
    assert.equal(loadTheme([]).uiFontSize, 14);
  });
});
