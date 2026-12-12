import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BUILT_IN_THEMES,
  CODE_FONT_SIZE_BASE_PX,
  CODE_FONT_SIZE_MAX_PX,
  CODE_FONT_SIZE_MIN_PX,
  CUSTOM_THEME_ID,
  DEFAULT_THEME,
  UI_FONT_SIZE_BASE_PX,
  UI_FONT_SIZE_MAX_PX,
  UI_FONT_SIZE_MIN_PX,
  deriveUiScaleTokens,
  detectPresetId,
  newCustomThemeId,
  normalizeCodeFontSize,
  normalizeUiFontSize,
  parseCustomThemes,
  terminalFontSize,
  parseThemePresetImport,
  removeCustomTheme,
  resolveVariant,
  upsertCustomTheme,
  type ThemeColors,
  type ThemePreset,
} from './theme';
import {
  PRESENCE_COLORS,
  PRESENCE_TEXT,
  SELECTION_COLORS,
  SKILL_COLORS,
  ULTRA_COLORS,
  UPDATE_COLORS,
  annotationColors,
  codeColors,
  contrastRatio,
  deriveThemeTokens,
  elevatedSurfaceColor,
  raisedSurfaceColor,
  readableStatusColor,
  relativeLuminance,
  surfaceStep,
} from './themeTokens';

const EXAMPLE_CUSTOM: ThemePreset = {
  id: 'custom-test',
  name: 'Test Theme',
  light: { bg: '#f0f0f0', fg: '#101010', surface: '#ffffff', border: '#dddddd', accent: '#181818' },
  dark: { bg: '#101010', fg: '#f0f0f0', surface: '#181818', border: '#282828', accent: '#e8e8e8' },
};

describe('BUILT_IN_THEMES', () => {
  it('keeps every variant of every preset on valid 6-digit hex colors', () => {
    for (const preset of BUILT_IN_THEMES) {
      for (const variant of [preset.light, preset.dark]) {
        for (const value of Object.values(variant)) {
          assert.match(value, /^#[0-9a-f]{6}$/i, `${preset.id} has an invalid color`);
        }
      }
    }
  });

  it('has unique ids and a default theme', () => {
    const ids = BUILT_IN_THEMES.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(DEFAULT_THEME.id, 'droid');
  });

  it('light canvases are soft off-whites with surfaces above them', () => {
    for (const preset of BUILT_IN_THEMES) {
      const { bg, surface } = preset.light;
      assert.ok(
        relativeLuminance(bg) < 0.96,
        `${preset.id} light bg ${bg} should sit below pure white`,
      );
      assert.ok(
        relativeLuminance(surface) > relativeLuminance(bg),
        `${preset.id} surfaces must lift above the canvas`,
      );
    }
  });

  it('keeps foreground text comfortably readable on every variant', () => {
    // Softened (non-black) foregrounds are intentional, but they must stay well
    // above WCAG AA's 4.5:1 for normal text on both canvas and raised surfaces.
    for (const preset of BUILT_IN_THEMES) {
      for (const variant of [preset.light, preset.dark]) {
        for (const surface of [variant.bg, variant.surface]) {
          assert.ok(
            contrastRatio(variant.fg, surface) >= 7,
            `${preset.id} fg ${variant.fg} on ${surface} should reach 7:1`,
          );
        }
      }
    }
  });

  it('keeps accent-colored text at WCAG AA on every variant', () => {
    // Accents appear as text (links, active labels), so each must reach 4.5:1
    // for normal text on both the canvas and raised surfaces of its variant.
    for (const preset of BUILT_IN_THEMES) {
      for (const variant of [preset.light, preset.dark]) {
        for (const surface of [variant.bg, variant.surface]) {
          assert.ok(
            contrastRatio(variant.accent, surface) >= 4.5,
            `${preset.id} accent ${variant.accent} on ${surface} should reach 4.5:1`,
          );
        }
      }
    }
  });
});

describe('readableStatusColor', () => {
  it('returns a shade that already reads on its canvas untouched', () => {
    const { bg } = DEFAULT_THEME.light;
    assert.equal(readableStatusColor('#1f7a4d', bg), '#1f7a4d');
    assert.equal(readableStatusColor('#9a5a0f', bg), '#9a5a0f');
  });
});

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

  it('keeps a field visible inside a floating layer', () => {
    for (const { name, tokens } of EVERY_VARIANT) {
      const ratio = contrastRatio(tokens['--field-raised'], tokens['--raised']);
      assert.ok(ratio >= 1.05, `${name} field on --raised is ${ratio.toFixed(3)}:1`);
    }
  });

  it('draws dividers as translucent tints of the text colour', () => {
    for (const { name, tokens } of EVERY_VARIANT) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(tokens['--text'].slice(i, i + 2), 16));
      const alphaOf = (token: `--${string}`) => {
        const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(tokens[token]);
        assert.ok(match, `${name} ${token} should be an rgba tint, got ${tokens[token]}`);
        assert.deepEqual(match.slice(1, 4).map(Number), [r, g, b], `${name} ${token} tint`);
        return Number(match[4]);
      };
      const divider = alphaOf('--divider');
      const strong = alphaOf('--divider-strong');
      assert.ok(divider > 0 && divider < strong && strong <= 0.2, `${name} divider alphas`);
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

  it('keeps the focus ring visible when the accent is close to the surfaces', () => {
    const tokens = tokensFor({ ...DEFAULT_THEME.light, accent: '#fcfcfc' });
    const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(tokens['--focus-ring']);
    assert.ok(match, `focus ring should be an rgba colour, got ${tokens['--focus-ring']}`);
    const [r, g, b, alpha] = match.slice(1).map(Number);
    for (const surface of ['--bg', '--surface', '--active'] as const) {
      const ground = [1, 3, 5].map((i) => parseInt(tokens[surface].slice(i, i + 2), 16));
      const ring = [r, g, b].map((channel, i) =>
        Math.round(ground[i] * (1 - alpha) + channel * alpha),
      );
      const ringHex = `#${ring.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
      const ratio = contrastRatio(ringHex, tokens[surface]);
      assert.ok(ratio >= 3, `focus ring on ${surface} is ${ratio.toFixed(2)}:1`);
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

  it('keeps the solid sidebar tone opaque when the frosted sidebar is on', () => {
    for (const scheme of ['dark', 'light'] as const) {
      const colors = DEFAULT_THEME[scheme];
      const frosted = deriveThemeTokens({ ...colors, diffStyle: 'soft', translucentSidebar: true });
      assert.notEqual(frosted['--sidebar'], frosted['--sidebar-solid'], scheme);
      assert.equal(frosted['--sidebar-solid'], tokensFor(colors)['--sidebar'], scheme);
    }
  });
});

describe('custom theme list helpers', () => {
  it('upsert appends or replaces by id without mutating the input; remove drops only that id', () => {
    const list = [EXAMPLE_CUSTOM];
    const appended = upsertCustomTheme(list, { ...EXAMPLE_CUSTOM, id: 'custom-two' });
    assert.deepEqual(
      appended.map((p) => p.id),
      ['custom-test', 'custom-two'],
    );
    const replaced = upsertCustomTheme(list, { ...EXAMPLE_CUSTOM, name: 'Renamed' });
    assert.equal(replaced.length, 1);
    assert.equal(replaced[0].name, 'Renamed');
    assert.equal(list[0].name, 'Test Theme');

    assert.deepEqual(
      removeCustomTheme(appended, 'custom-test').map((p) => p.id),
      ['custom-two'],
    );
    assert.equal(removeCustomTheme(appended, 'nope').length, 2);
  });
});

describe('resolveVariant', () => {
  it('falls back to the dark variant for system when no preference is readable', () => {
    // node:test has no window, so matchMedia is unavailable.
    assert.equal(resolveVariant(DEFAULT_THEME, 'system'), DEFAULT_THEME.dark);
  });
});

describe('detectPresetId', () => {
  it('matches built-in and custom variants exactly, ignoring hex case, else reports custom', () => {
    assert.equal(detectPresetId({ ...DEFAULT_THEME.dark }), DEFAULT_THEME.id);
    assert.equal(detectPresetId({ ...BUILT_IN_THEMES[1].light }), BUILT_IN_THEMES[1].id);
    const upper = { ...DEFAULT_THEME.dark, bg: DEFAULT_THEME.dark.bg.toUpperCase() };
    assert.equal(detectPresetId(upper), DEFAULT_THEME.id);
    assert.equal(detectPresetId({ ...EXAMPLE_CUSTOM.dark }, [EXAMPLE_CUSTOM]), EXAMPLE_CUSTOM.id);
    assert.equal(
      detectPresetId({ ...DEFAULT_THEME.dark, accent: '#ee6018' }, [EXAMPLE_CUSTOM]),
      CUSTOM_THEME_ID,
    );
  });
});

describe('surfaceStep', () => {
  it('lifts every raised rung clear of the canvas in both schemes', () => {
    // Light presets put their surface above the canvas, so the rungs step
    // darker. Measuring them from the surface used to land the first one back
    // on the canvas, which hid popovers, menus and fields in light mode.
    for (const preset of BUILT_IN_THEMES) {
      for (const variant of [preset.light, preset.dark]) {
        const elevated = surfaceStep(variant, 'elevated');
        const active = surfaceStep(variant, 'active');
        for (const [rung, name] of [
          [elevated, 'elevated'],
          [active, 'active'],
        ] as const) {
          for (const base of [variant.bg, variant.surface]) {
            assert.ok(
              contrastRatio(rung, base) >= 1.05,
              `${preset.id} ${name} ${rung} should stay visible on ${base}`,
            );
          }
        }
        assert.ok(
          contrastRatio(active, elevated) >= 1.05,
          `${preset.id} active ${active} should stay visible on elevated ${elevated}`,
        );
      }
    }
  });
});

describe('fixed label colors', () => {
  it('keeps skill and ultra labels WCAG AA readable on every built-in raised surface', () => {
    for (const preset of BUILT_IN_THEMES) {
      for (const scheme of ['light', 'dark'] as const) {
        const elevated = elevatedSurfaceColor(preset[scheme]);
        assert.ok(
          contrastRatio(SKILL_COLORS[scheme], elevated) >= 4.5,
          `${preset.id} ${scheme} skill label should reach 4.5:1`,
        );
        assert.ok(
          contrastRatio(ULTRA_COLORS[scheme], elevated) >= 4.5,
          `${preset.id} ${scheme} ultra label should reach 4.5:1`,
        );
      }
    }
  });

  it('keeps a board selection readable on every built-in board and its chrome', () => {
    for (const preset of BUILT_IN_THEMES) {
      for (const scheme of ['light', 'dark'] as const) {
        const { line, label, text } = SELECTION_COLORS[scheme];
        const board = preset[scheme].bg;
        for (const ground of [board, raisedSurfaceColor(preset[scheme])]) {
          assert.ok(
            contrastRatio(label, ground) >= 4.5,
            `${preset.id} ${scheme} selected label should reach 4.5:1 on ${ground}`,
          );
        }
        // An outline is not text: WCAG asks 3:1 of it against the board.
        assert.ok(contrastRatio(line, board) >= 3, `${preset.id} ${scheme} selection outline`);
        assert.ok(contrastRatio(text, line) >= 4.5, `${scheme} size badge text`);
      }
    }
  });

  it('keeps every presence colour under its name pill and visible on every built-in board', () => {
    for (const preset of BUILT_IN_THEMES) {
      for (const scheme of ['light', 'dark'] as const) {
        const variant = preset[scheme];
        for (const [name, color] of Object.entries(PRESENCE_COLORS[scheme])) {
          const label = `${preset.id} ${scheme} ${name}`;
          assert.ok(contrastRatio(PRESENCE_TEXT[scheme], color) >= 4.5, `${label} pill text`);
          // The edge, halftone and cursor are not text: 3:1 against the board
          // and the raised sheet of a frame being written.
          for (const ground of [variant.bg, raisedSurfaceColor(variant)])
            assert.ok(contrastRatio(color, ground) >= 3, `${label} on ${ground}`);
        }
      }
    }
  });

  it('keeps every annotation colour readable on the board, and note text on its fill', () => {
    // Custom boards in the mid tones the tuned palettes cannot read on.
    const custom = {
      'grey dark': { bg: '#5a5a5a', fg: '#f5f5f5', surface: '#626262' },
      'grey light': { bg: '#8c8c8c', fg: '#111111', surface: '#949494' },
      'tan light': { bg: '#d9c7a3', fg: '#2a2116', surface: '#e2d2b2' },
    };
    const boards = [
      ...BUILT_IN_THEMES.flatMap((preset) =>
        (['light', 'dark'] as const).map(
          (scheme) => [`${preset.id} ${scheme}`, preset[scheme]] as const,
        ),
      ),
      ...Object.entries(custom),
    ];
    for (const [board, variant] of boards) {
      const colors = Object.entries(annotationColors(variant));
      assert.equal(colors.length, 7);
      for (const [name, { stroke, fill }] of colors) {
        // A text label is drawn in the stroke, so it is held to text contrast.
        for (const ground of [variant.bg, raisedSurfaceColor(variant)]) {
          assert.ok(
            contrastRatio(stroke, ground) >= 4.5,
            `${board} ${name} stroke should reach 4.5:1 on ${ground}`,
          );
        }
        assert.ok(
          contrastRatio(variant.fg, fill) >= 4.5,
          `${board} note text should reach 4.5:1 on its ${name} fill`,
        );
      }
    }
  });

  it('keeps the update pill label readable on both of its blues', () => {
    for (const blue of [UPDATE_COLORS.base, UPDATE_COLORS.hover]) {
      assert.ok(
        contrastRatio('#ffffff', blue) >= 4.5,
        `update pill label should reach 4.5:1 on ${blue}`,
      );
    }
  });
});

describe('codeColors', () => {
  it('keeps every syntax token at WCAG AA on every code ground', () => {
    // The drawer's code ground, plus the canvas and elevated tones the
    // transcript's code cards sit between.
    for (const preset of BUILT_IN_THEMES) {
      for (const scheme of ['light', 'dark'] as const) {
        const variant = preset[scheme];
        const { bg, ...tokens } = codeColors(variant);
        for (const ground of [bg, variant.bg, elevatedSurfaceColor(variant)]) {
          for (const [name, color] of Object.entries(tokens)) {
            assert.ok(
              contrastRatio(color, ground) >= 4.5,
              `${preset.id} ${scheme} ${name} ${color} should reach 4.5:1 on ${ground}`,
            );
          }
        }
      }
    }
  });

  it('sets the code ground only a few percent off the drawer around it', () => {
    for (const preset of BUILT_IN_THEMES) {
      for (const scheme of ['light', 'dark'] as const) {
        const ratio = contrastRatio(
          codeColors(preset[scheme]).bg,
          raisedSurfaceColor(preset[scheme]),
        );
        assert.ok(
          ratio > 1.01 && ratio < 1.25,
          `${preset.id} ${scheme} code ground at ${String(ratio)}`,
        );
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

describe('parseThemePresetImport', () => {
  it('accepts a valid export payload and rejects incomplete ones', () => {
    const payload = {
      name: EXAMPLE_CUSTOM.name,
      light: EXAMPLE_CUSTOM.light,
      dark: EXAMPLE_CUSTOM.dark,
    };
    assert.deepEqual(parseThemePresetImport(payload), payload);
    assert.equal(parseThemePresetImport(null), null);
    assert.equal(parseThemePresetImport({ name: 'x' }), null);
    assert.equal(
      parseThemePresetImport({ name: 'x', light: EXAMPLE_CUSTOM.light, dark: { bg: '#000000' } }),
      null,
    );
  });
});

describe('newCustomThemeId', () => {
  it('generates unique custom-prefixed ids', () => {
    const a = newCustomThemeId();
    const b = newCustomThemeId();
    assert.match(a, /^custom-/);
    assert.notEqual(a, b);
  });
});

describe('UI font scaling helpers', () => {
  it('normalizes font sizes to the single-source slider ranges and rejects malformed values', () => {
    assert.equal(normalizeUiFontSize(13), 13);
    assert.equal(normalizeUiFontSize(14), UI_FONT_SIZE_BASE_PX);
    assert.equal(normalizeUiFontSize(18), UI_FONT_SIZE_MAX_PX);
    assert.equal(normalizeUiFontSize(10), UI_FONT_SIZE_MIN_PX);
    assert.equal(normalizeUiFontSize(80), UI_FONT_SIZE_MAX_PX);
    assert.equal(normalizeUiFontSize(0), UI_FONT_SIZE_BASE_PX);
    assert.equal(normalizeUiFontSize(-12), UI_FONT_SIZE_BASE_PX);
    assert.equal(normalizeUiFontSize(Number.NaN), UI_FONT_SIZE_BASE_PX);
    assert.equal(normalizeUiFontSize(Number.POSITIVE_INFINITY), UI_FONT_SIZE_BASE_PX);
    assert.equal(normalizeUiFontSize('13'), UI_FONT_SIZE_BASE_PX);

    assert.equal(normalizeCodeFontSize(12), CODE_FONT_SIZE_BASE_PX);
    assert.equal(normalizeCodeFontSize(6), CODE_FONT_SIZE_MIN_PX);
    assert.equal(normalizeCodeFontSize(24), CODE_FONT_SIZE_MAX_PX);
    assert.equal(normalizeCodeFontSize('12'), CODE_FONT_SIZE_BASE_PX);
  });

  it('derives the 14px UI and 12px code baselines exactly as docs/design-system/tokens.json specifies', () => {
    const spec = JSON.parse(
      readFileSync(new URL('../../docs/design-system/tokens.json', import.meta.url), 'utf8'),
    ) as {
      type: {
        groups: { styles: { name: string; fontSize: string; lineHeight: string }[] }[];
      };
      size: { tokens: { name: string; value: string }[] };
    };
    const tokens = deriveUiScaleTokens(UI_FONT_SIZE_BASE_PX, CODE_FONT_SIZE_BASE_PX);

    for (const style of spec.type.groups.flatMap((g) => g.styles)) {
      if (style.name === 'code' || style.name === 'body-strong') continue;
      assert.equal(tokens[`--font-size-${style.name}`], style.fontSize, `${style.name} size`);
      assert.equal(tokens[`--line-height-${style.name}`], style.lineHeight, `${style.name} line`);
    }
    for (const token of spec.size.tokens) {
      if (!token.name.startsWith('icon-') && !token.name.startsWith('control-')) continue;
      // A finger does not scale with the UI size: index.css fixes it at 44px.
      if (token.name === 'control-touch') continue;
      assert.equal(tokens[`--size-${token.name}`], token.value, token.name);
    }
  });

  it('produces crisp integer fonts, even line heights/sizes, and keeps code-sm below code across ranges', () => {
    for (let ui = UI_FONT_SIZE_MIN_PX; ui <= UI_FONT_SIZE_MAX_PX; ui++) {
      for (const code of [CODE_FONT_SIZE_MIN_PX, CODE_FONT_SIZE_BASE_PX, CODE_FONT_SIZE_MAX_PX]) {
        const tokens = deriveUiScaleTokens(ui, code);
        for (const [name, value] of Object.entries(tokens)) {
          assert.match(value, /^\d+px$/, `${name} at ui=${ui} code=${code}`);
          const px = Number.parseInt(value, 10);
          if (name.startsWith('--line-height-') || name.startsWith('--size-')) {
            assert.equal(px % 2, 0, `${name} (${px}px) at ui=${ui} code=${code} must be even`);
          }
        }
        // Titlebar controls stay inside the fixed 36px macOS window chrome row.
        const controlSm = Number.parseInt(tokens['--size-control-sm'], 10);
        assert.ok(controlSm >= 24 && controlSm <= 32, `control-sm=${controlSm} at ui=${ui}`);
        // code-sm tracks codeFontSize and never overtakes text-code.
        const codeSm = Number.parseInt(tokens['--font-size-code-sm'], 10);
        assert.ok(codeSm < code, `code-sm (${codeSm}) must be < code (${code}) at ui=${ui}`);
        for (const style of [
          'hero',
          'headline',
          'display',
          'title',
          'heading',
          'subheading',
          'prose',
          'body-lg',
          'body',
          'label',
          'caption',
          'overline',
          'code-sm',
        ]) {
          const fs = Number.parseInt(tokens[`--font-size-${style}`], 10);
          const lh = Number.parseInt(tokens[`--line-height-${style}`], 10);
          assert.ok(lh >= fs + 2, `${style} line-height ${lh} < font-size ${fs} + 2`);
        }
      }
    }
    const t12 = deriveUiScaleTokens(12);
    const t14 = deriveUiScaleTokens(14);
    const t18 = deriveUiScaleTokens(18);
    assert.ok(
      Number.parseInt(t12['--font-size-body'], 10) < Number.parseInt(t14['--font-size-body'], 10) &&
        Number.parseInt(t14['--font-size-body'], 10) < Number.parseInt(t18['--font-size-body'], 10),
    );
    // Changing UI font size alone never changes code-sm.
    assert.equal(t12['--font-size-code-sm'], t18['--font-size-code-sm']);
    // Persisted fractional code sizes still produce integer code-sm < code.
    assert.equal(deriveUiScaleTokens(14, 10.4)['--font-size-code-sm'], '9px');
    // Terminal font size scales cleanly from 12px at the 14px UI baseline.
    assert.equal(terminalFontSize(12), 10);
    assert.equal(terminalFontSize(14), 12);
    assert.equal(terminalFontSize(18), 15);
  });
});
