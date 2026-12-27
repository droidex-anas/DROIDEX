import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BUILT_IN_THEMES,
  DEFAULT_THEME,
  parseCustomThemes,
  type ThemeColors,
  type ThemePreset,
} from './theme';
import { contrastRatio, deriveThemeTokens } from './themeTokens';

const EXAMPLE_CUSTOM: ThemePreset = {
  id: 'custom-test',
  name: 'Test Theme',
  light: { bg: '#f0f0f0', fg: '#101010', surface: '#ffffff', border: '#dddddd', accent: '#181818' },
  dark: { bg: '#101010', fg: '#f0f0f0', surface: '#181818', border: '#282828', accent: '#e8e8e8' },
};

const tokensFor = (colors: ThemeColors) =>
  deriveThemeTokens({ ...colors, diffStyle: 'soft', translucentSidebar: false });

const EVERY_VARIANT = BUILT_IN_THEMES.flatMap((preset) =>
  (['light', 'dark'] as const).map((scheme) => ({
    name: `${preset.id} ${scheme}`,
    tokens: tokensFor(preset[scheme]),
  })),
);

describe('deriveThemeTokens', () => {
  it('keeps muted, secondary and status text at AA on every surface, active included', () => {
    const surfaces = [
      '--bg',
      '--surface',
      '--elevated',
      '--field',
      '--field-raised',
      '--active',
      '--raised',
      '--sidebar',
    ] as const;
    const texts = [
      '--text-secondary',
      '--text-muted',
      '--text-quiet',
      '--success',
      '--warning',
      '--danger',
    ] as const;
    for (const { name, tokens } of EVERY_VARIANT) {
      for (const text of texts) {
        for (const surface of surfaces) {
          const ratio = contrastRatio(tokens[text], tokens[surface]);
          assert.ok(ratio >= 4.5, `${name} ${text} on ${surface} is ${ratio.toFixed(2)}:1`);
        }
      }
      const onActive = (token: `--${string}`) => contrastRatio(tokens[token], tokens['--active']);
      assert.ok(
        onActive('--text') >= onActive('--text-secondary') &&
          onActive('--text-secondary') > onActive('--text-muted') &&
          onActive('--text-muted') >= onActive('--text-quiet'),
        `${name} text tones should step down text > secondary > muted >= quiet`,
      );
    }
  });

  it('makes light hover and selection fills read about as clearly as dark ones', () => {
    for (const { name, tokens } of EVERY_VARIANT) {
      for (const ground of ['--sidebar', '--bg'] as const) {
        const hover = contrastRatio(tokens['--elevated'], tokens[ground]);
        const selected = contrastRatio(tokens['--active'], tokens[ground]);
        assert.ok(hover >= 1.12, `${name} hover on ${ground} is ${hover.toFixed(3)}:1`);
        assert.ok(selected >= 1.28, `${name} selection on ${ground} is ${selected.toFixed(3)}:1`);
      }
    }
  });

  it('dims a light page behind a sheet so the sheet stands off it', () => {
    for (const { name, tokens } of EVERY_VARIANT.filter((v) => v.name.endsWith('light'))) {
      const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(tokens['--scrim']);
      assert.ok(match, `${name} scrim should be an rgba colour, got ${tokens['--scrim']}`);
      const [r, g, b, alpha] = match.slice(1).map(Number);
      const ground = [1, 3, 5].map((i) => parseInt(tokens['--bg'].slice(i, i + 2), 16));
      const washed = [r, g, b].map((channel, i) =>
        Math.round(ground[i] * (1 - alpha) + channel * alpha),
      );
      const washedHex = `#${washed.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
      const ratio = contrastRatio(tokens['--surface'], washedHex);
      assert.ok(ratio >= 1.5, `${name} sheet on its scrim is ${ratio.toFixed(2)}:1`);
    }
  });

  it('derives the Default preset exactly as docs/design-system/tokens.json specifies', () => {
    const spec = JSON.parse(
      readFileSync(new URL('../../docs/design-system/tokens.json', import.meta.url), 'utf8'),
    ) as { color: { tokens: { name: string; value: { dark: string; light: string } }[] } };
    for (const scheme of ['dark', 'light'] as const) {
      const tokens = tokensFor(DEFAULT_THEME[scheme]);
      // Brand colours are fixed :root values in index.css, not theme-derived.
      for (const { name, value } of spec.color.tokens.filter((t) => !t.name.startsWith('brand-'))) {
        assert.equal(tokens[`--${name}`], value[scheme], `${scheme} ${name}`);
      }
    }
  });
});

describe('parseCustomThemes', () => {
  it('drops malformed entries, blank names, and non-array payloads, trimming names', () => {
    assert.deepEqual(parseCustomThemes(null), []);
    assert.deepEqual(parseCustomThemes('nope'), []);
    assert.deepEqual(
      parseCustomThemes([
        EXAMPLE_CUSTOM,
        { id: 'x', name: 'Missing variants' },
        { id: '', name: 'No id', light: EXAMPLE_CUSTOM.light, dark: EXAMPLE_CUSTOM.dark },
        {
          id: 'y',
          name: 'Bad hex',
          light: { ...EXAMPLE_CUSTOM.light, bg: 'red' },
          dark: EXAMPLE_CUSTOM.dark,
        },
        null,
      ]),
      [EXAMPLE_CUSTOM],
    );
    const [parsed] = parseCustomThemes([{ ...EXAMPLE_CUSTOM, name: '  Padded  ' }]);
    assert.equal(parsed.name, 'Padded');
    assert.deepEqual(parseCustomThemes([{ ...EXAMPLE_CUSTOM, name: '   ' }]), []);
  });
});
