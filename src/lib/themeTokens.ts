import type { DiffStyle } from '../hooks/persistedThemePreferences';
import type { ProviderKind } from '@droidex/protocol';
import { diffPaletteForTheme } from './diffTheme';

// The theme values every colour and shadow token derives from. ThemeSettings
// satisfies it; the preset's `border` colour is not an input, because dividers
// are translucent tints of the text colour (docs/design-system/tokens.json).
export interface ThemeTokenSource {
  bg: string;
  fg: string;
  surface: string;
  accent: string;
  diffStyle: DiffStyle;
  translucentSidebar: boolean;
}

/** CSS custom property name → value, as applyTheme writes them on :root. */
export type ThemeTokens = Record<`--${string}`, string>;

type Scheme = 'dark' | 'light';

// WCAG AA for normal text: muted and status text run 11–13px, so the
// large-text 3:1 tier never applies to them.
const AA_TEXT = 4.5;
const SECONDARY_TEXT = 6.2;
// WCAG non-text contrast, the floor for the keyboard focus ring.
const FOCUS_RING_CONTRAST = 3;

export const SKILL_COLORS = {
  dark: '#93c5fd',
  light: '#1d4ed8',
} as const;

// The sidebar's update pill is a system signal, not chrome, so it keeps a fixed
// blue in both schemes the way the status colors do: a monochrome accent must
// never tint "an update is waiting" into the surrounding UI.
export const UPDATE_COLORS = {
  base: '#005fc8',
  hover: '#0054b2',
  label: '#ffffff',
} as const;

// The Visualize plugin's mark keeps its own pink beside the blue label.
const VISUALIZE_MARK_COLORS = { dark: '#f472b6', light: '#b8307a' } as const;

// The ultra level and Ultracode read by hue on every theme, the way skills and links
// do: the neutral accent cannot say "this one is different" when it is the same
// tone the rest of the chrome already uses. Each scheme carries the shade that
// keeps AA for 12px label text on its composer surface (--elevated).
export const ULTRA_COLORS = {
  dark: '#bba6ff',
  light: '#6d28d9',
} as const;

// A new chat's artwork is lit in its harness's own hue, so the screen says which
// harness the chat runs on before anything is typed. Brand art, not chrome: the
// neutral accent never tints it.
export const HARNESS_ART_COLORS: Record<ProviderKind, string> = {
  droid: '#ee6018',
  claude: '#d97757',
  codex: '#6e8bff',
  devin: '#d8d4cf',
  opencode: '#cfcecd',
};

// Hyperlinks read by hue, like skills and status do. The neutral accent governs
// chrome and is near-white in dark themes, which left links looking like plain
// underlined text everywhere they appeared.
const LINK_COLORS = {
  dark: '#7cb2ff',
  light: '#1d4ed8',
} as const;

// Semantic status colours are fixed, never accent-derived, so they read as
// green/amber/red even on a monochrome theme. Each theme darkens (light) or
// lightens (dark) them only as far as its own surfaces demand.
export const STATUS_COLORS = {
  success: { dark: '#4fae82', light: '#1f7a4d' },
  warning: { dark: '#d9913a', light: '#9a5a0f' },
  danger: { dark: '#cf5d54', light: '#b3312a' },
} as const;

// The dot on a chat or project that is asking the user for something. It has to
// look yellow, which `warning` cannot on light: that is a text colour, and AA
// darkens it to brown. Light takes the deepest shade that is still yellow.
const ASKING_COLORS = { dark: '#facc15', light: '#e6b000' } as const;

// A design board's selection reads by hue in both schemes, as a design tool's
// does: the neutral accent is near-white or near-black, so an accent outline
// around a frame reads as a hard box rather than "this one is selected".
// `line` draws the outline and handles and fills the size badge, whose `text`
// keeps AA on it; `label` is the blue a selected name is written in, AA on the
// board and its raised chrome in every built-in preset. On dark, a blue light
// enough for that is too light to carry white, so the two part.
export const SELECTION_COLORS = {
  dark: { line: '#1d6cff', label: '#7cb2ff', text: '#ffffff' },
  light: { line: '#1a64dc', label: '#1a64dc', text: '#ffffff' },
} as const;

// The colours an agent at work on a design board is drawn in: its cursor, its
// name pill, the halftone it paints and the frame's edge while it works. Each
// keeps its pill's text (PRESENCE_TEXT) at AA, and its edge at 3:1 on every
// built-in board and on the raised sheet the edge is drawn over. On dark, a
// colour bright enough for that edge cannot carry white text, so dark pills are
// written in near-black, and the dark shades share one luminance so none
// outweighs another.
export const PRESENCE_COLORS = {
  dark: {
    crimson: '#ff5c93',
    green: '#2bae3b',
    blue: '#5996ff',
    violet: '#b47bff',
    amber: '#ec7700',
    teal: '#14a8b0',
  },
  light: {
    crimson: '#a31a4b',
    green: '#2a7a33',
    blue: '#1f5fc9',
    violet: '#7438c4',
    amber: '#8f4c05',
    teal: '#0e6a70',
  },
} as const;

export const PRESENCE_TEXT = {
  dark: '#111111',
  light: '#ffffff',
} as const;

export type PresenceColor = keyof (typeof PRESENCE_COLORS)['light'];

// A bot's body colours, its eye ink and the shine on its body. Bright
// mid-tones that carry dark eyes and read on both themes, so they stay the
// same in light and dark.
const BOT_COLORS = {
  orange: '#ff8a4f',
  teal: '#57c2a6',
  blue: '#7397ff',
  violet: '#a98bff',
  rose: '#f583a4',
  amber: '#f2b544',
  ink: '#1f1b17',
  shine: '#ffffff',
  // Your side of the bot's chat. Deep enough for white words; amber carries dark ones.
  'accent-blue': '#0070eb',
  'accent-orange': '#cc4a00',
  'accent-teal': '#00806a',
  'accent-indigo': '#5654d4',
  'accent-violet': '#8a45d6',
  'accent-rose': '#d42a63',
  'accent-amber': '#ffc53d',
} as const;

// The seven colours a board annotation can be drawn in, by the token names the
// canvas stores. Muted, so a sketch never shouts over the designs it marks up,
// yet each keeps AA for text on the board and its raised chrome in every
// built-in preset, because a text label is drawn in it. A custom board these
// cannot read on pulls them toward its text colour (see annotationColors).
const ANNOTATION_STROKES = {
  dark: {
    ink: '#d8d4cf',
    red: '#f49a90',
    orange: '#e8a46c',
    yellow: '#d8bd5c',
    green: '#86c08a',
    blue: '#92b6f2',
    violet: '#c8abee',
  },
  light: {
    ink: '#3a3632',
    red: '#b4362c',
    orange: '#a34e17',
    yellow: '#806408',
    green: '#367339',
    blue: '#2f62b5',
    violet: '#7446a8',
  },
} as const;

// Code reads in one small, muted palette wherever it is shown: the Canvas
// source drawer, the files preview and transcript JSON. Four hues and a grey;
// each hue keeps AA for 12px code on the code ground and on the transcript's
// code cards in every built-in preset.
const SYNTAX_COLORS = {
  dark: { keyword: '#b9a3dc', string: '#9dbf8e', number: '#d6ac78', function: '#8eb3dc' },
  light: { keyword: '#7b4799', string: '#356842', number: '#895117', function: '#305f95' },
} as const;
const SOFT_FILL_ALPHA = { dark: 0.12, light: 0.08 } as const;
const DIVIDER_ALPHA = {
  dark: { divider: 0.07, strong: 0.12 },
  light: { divider: 0.08, strong: 0.14 },
} as const;
const FOCUS_RING_ALPHA = { dark: 0.4, light: 0.55 } as const;
// The wash behind a modal sheet, drawer or dialog. Dark dims the page toward
// the canvas; light needs a dark wash, since a canvas-tinted one turns the page
// near-white and the white sheet's edge disappears.
const SCRIM = { dark: { from: 'bg', alpha: 0.6 }, light: { from: 'fg', alpha: 0.32 } } as const;
// Controls on raised chrome hover and press with a tint of the text rather
// than a ramp rung, so one fill reads on a floating bar, a sheet and the board.
const RAISED_TINT_ALPHA = { hover: 0.08, pressed: 0.12 } as const;

// Each shadow carries a faint 1px ring (white on dark, ink on light) that
// gives floating layers their edge in place of a border. Dark drops are deep
// and near-black. Light layers can't lift by tone (raised is already near
// white), so their ring and drop carry the lift, kept soft so paper stays clean.
const SHADOWS = {
  dark: {
    sm: '0 0 0 1px rgba(255, 255, 255, 0.04), 0 4px 16px rgba(0, 0, 0, 0.28)',
    lg: '0 0 0 1px rgba(255, 255, 255, 0.05), 0 10px 40px rgba(0, 0, 0, 0.35)',
  },
  light: {
    sm: '0 0 0 1px rgba(28, 25, 23, 0.06), 0 1px 2px rgba(28, 25, 23, 0.05), 0 4px 12px rgba(28, 25, 23, 0.06)',
    lg: '0 0 0 1px rgba(28, 25, 23, 0.06), 0 2px 6px rgba(28, 25, 23, 0.05), 0 12px 32px rgba(28, 25, 23, 0.1)',
  },
} as const;

// On a full black window tone barely parts anything, so the ring around the main
// panel, the composer and every floating layer carries the edge instead.
const BLACK_WINDOW_SHADOWS = {
  sm: '0 0 0 1px rgba(255, 255, 255, 0.12), 0 4px 16px rgba(0, 0, 0, 0.28)',
  lg: '0 0 0 1px rgba(255, 255, 255, 0.14), 0 10px 40px rgba(0, 0, 0, 0.35)',
} as const;

// How far the hover (`elevated`) and selected (`active`) rungs step from their
// base, in RGB units. Contrast ratios compress near white, so light rungs step
// further to read as clearly as dark ones: about 1.13:1 for hover and 1.3:1
// for selection against the sidebar in both schemes.
const RUNG_STEPS = {
  dark: { elevated: 13, active: 26 },
  light: { elevated: 20, active: 34 },
} as const;
type Rung = keyof (typeof RUNG_STEPS)['dark'];

export function deriveThemeTokens(theme: ThemeTokenSource): ThemeTokens {
  const scheme: Scheme = isDarkCanvas(theme.bg) ? 'dark' : 'light';
  const elevated = elevatedSurfaceColor(theme);
  const active = surfaceStep(theme, 'active');
  const raised = raisedSurfaceColor(theme);
  const sidebar = sidebarColor(theme);
  const shadows = isBlackWindow(theme) ? BLACK_WINDOW_SHADOWS : SHADOWS[scheme];
  // Text and status colours must read on every surface, so they are tuned
  // against the one they read worst on (the top of the ramp, `active`, for
  // every built-in preset).
  const ground = hardestSurface(theme.fg, [
    theme.bg,
    theme.surface,
    elevated,
    active,
    raised,
    sidebar,
  ]);
  // Secondary keeps 6.2:1, or sits halfway between text and muted when the
  // text is too close to that for three distinct tones (Catppuccin dark).
  const secondaryFloor = Math.max(
    AA_TEXT,
    Math.min(SECONDARY_TEXT, (contrastRatio(theme.fg, ground) + AA_TEXT) / 2),
  );
  const success = readableStatusColor(STATUS_COLORS.success[scheme], ground);
  const warning = readableStatusColor(STATUS_COLORS.warning[scheme], ground);
  const danger = readableStatusColor(STATUS_COLORS.danger[scheme], ground);
  const diff = diffPaletteForTheme(scheme === 'dark', theme.diffStyle);

  return {
    '--bg': theme.bg,
    '--surface': theme.surface,
    '--elevated': elevated,
    // Fields share the elevated rung today: a raised pad on dark, a recessed
    // well on light. Kept separate so fields can move on their own.
    '--field': elevated,
    // A field inside a floating layer, where index.css makes it --field. On
    // dark the layer is the elevated rung itself, so the field sinks halfway
    // to the canvas as a recessed well; light fields already read on near-white.
    '--field-raised': scheme === 'dark' ? mixHex(raised, theme.bg, 0.5) : elevated,
    '--active': active,
    '--raised': raised,
    '--raised-hover': withAlpha(theme.fg, RAISED_TINT_ALPHA.hover),
    '--raised-pressed': withAlpha(theme.fg, RAISED_TINT_ALPHA.pressed),
    '--sidebar': sidebarFill(sidebar, scheme, theme.translucentSidebar),
    // The sidebar tone without vibrancy, for side panels drawn over app content.
    '--sidebar-solid': sidebar,
    '--divider': withAlpha(theme.fg, DIVIDER_ALPHA[scheme].divider),
    '--divider-strong': withAlpha(theme.fg, DIVIDER_ALPHA[scheme].strong),
    '--scrim': withAlpha(theme[SCRIM[scheme].from], SCRIM[scheme].alpha),
    '--text': theme.fg,
    '--text-secondary': textTone(theme.fg, ground, scheme, 30, secondaryFloor),
    '--text-muted': textTone(theme.fg, ground, scheme, 70, AA_TEXT),
    // Readable but receding, for the agent's thinking. Dark themes leave muted
    // well above AA, so quiet steps further down; light muted already sits at
    // the floor, so there the two match.
    '--text-quiet': textTone(theme.fg, ground, scheme, 80, AA_TEXT),
    '--accent': theme.accent,
    '--focus-ring': focusRingColor(theme.accent, theme.fg, ground, FOCUS_RING_ALPHA[scheme]),
    '--link': LINK_COLORS[scheme],
    '--skill': SKILL_COLORS[scheme],
    '--visualize-mark': VISUALIZE_MARK_COLORS[scheme],
    '--ultra': ULTRA_COLORS[scheme],
    '--success': success,
    '--success-soft': withAlpha(success, SOFT_FILL_ALPHA[scheme]),
    '--warning': warning,
    '--warning-soft': withAlpha(warning, SOFT_FILL_ALPHA[scheme]),
    '--danger': danger,
    '--danger-soft': withAlpha(danger, SOFT_FILL_ALPHA[scheme]),
    '--asking': ASKING_COLORS[scheme],
    '--update': UPDATE_COLORS.base,
    '--update-hover': UPDATE_COLORS.hover,
    '--on-update': UPDATE_COLORS.label,
    '--shadow-sm': shadows.sm,
    '--shadow-lg': shadows.lg,
    '--diff-add-fg': diff.addFg,
    '--diff-add-bg': diff.addBg,
    '--diff-add-gutter': diff.addGutter,
    '--diff-del-fg': diff.delFg,
    '--diff-del-bg': diff.delBg,
    '--diff-del-gutter': diff.delGutter,
    '--diff-hunk-bg': diff.hunkBg,
    '--diff-hunk-fg': diff.hunkFg,
    '--selection': SELECTION_COLORS[scheme].line,
    '--selection-label': SELECTION_COLORS[scheme].label,
    '--on-selection': SELECTION_COLORS[scheme].text,
    ...presenceTokens(scheme),
    ...botTokens(),
    ...codeTokens(theme),
    ...annotationTokens(theme),
  };
}

function presenceTokens(scheme: Scheme): ThemeTokens {
  return {
    ...Object.fromEntries(
      Object.entries(PRESENCE_COLORS[scheme]).map(([name, color]) => [`--presence-${name}`, color]),
    ),
    '--on-presence': PRESENCE_TEXT[scheme],
  };
}

function botTokens(): ThemeTokens {
  return Object.fromEntries(
    Object.entries(BOT_COLORS).map(([name, color]) => [`--bot-${name}`, color]),
  );
}

function codeTokens(theme: { bg: string; surface: string; fg: string }): ThemeTokens {
  return Object.fromEntries(
    Object.entries(codeColors(theme)).map(([name, color]) => [`--code-${name}`, color]),
  );
}

function annotationTokens(theme: { bg: string; surface: string; fg: string }): ThemeTokens {
  return Object.fromEntries(
    Object.entries(annotationColors(theme)).flatMap(([name, { stroke, fill }]) => [
      [`--annotation-${name}`, stroke],
      [`--annotation-${name}-fill`, fill],
    ]),
  );
}

/**
 * Each annotation colour's stroke and the fill a note of that colour sits on:
 * the stroke washed into the board, far enough that body text reads on it.
 * A stroke pulls toward the theme's text until it reads on the harder of the
 * board and its raised chrome, and a fill washes further into the board until
 * the text reads on it. A board whose raised chrome crowds the stroke (mid-grey
 * with light text) admits no colour that reads on both, so the pull keeps to
 * the board, where the marks are drawn.
 */
export function annotationColors(theme: { bg: string; surface: string; fg: string }) {
  const bgIsDark = isDarkCanvas(theme.bg);
  const raised = raisedSurfaceColor(theme);
  return Object.fromEntries(
    Object.entries(ANNOTATION_STROKES[bgIsDark ? 'dark' : 'light']).map(([name, tuned]) => {
      const ground =
        contrastRatio(tuned, theme.bg) < contrastRatio(tuned, raised) ? theme.bg : raised;
      const stroke = pullToContrast(tuned, theme.fg, ground, AA_TEXT);
      const wash = mixHex(stroke, theme.bg, bgIsDark ? 0.78 : 0.75);
      return [name, { stroke, fill: pullToContrast(wash, theme.bg, theme.fg, AA_TEXT) }];
    }),
  );
}

// The ground source sits on, a few percent off the raised drawer that holds it
// rather than a block of its own. Comments are as quiet as AA allows on the
// harder of that ground and the transcript's elevated code cards.
export function codeColors(theme: { bg: string; surface: string; fg: string }) {
  const bgIsDark = isDarkCanvas(theme.bg);
  const bg = mixHex(raisedSurfaceColor(theme), theme.bg, bgIsDark ? 0.35 : 0.5);
  const elevated = elevatedSurfaceColor(theme);
  const ground = contrastRatio(theme.fg, bg) < contrastRatio(theme.fg, elevated) ? bg : elevated;
  return {
    bg,
    comment: mixToContrast(theme.fg, ground, AA_TEXT),
    ...SYNTAX_COLORS[bgIsDark ? 'dark' : 'light'],
  };
}

// When the translucent sidebar is on, the window is transparent and macOS blurs
// the desktop behind it (electron/windowAppearance.cjs), so the fill alone lets
// it through. A CSS backdrop blur here would never reach the desktop, only the
// app's own pixels. Light keeps a mostly solid fill, because the material
// under it can be dark and would show as a muddy tint.
function sidebarFill(sidebar: string, scheme: Scheme, translucent: boolean): string {
  if (!translucent) return sidebar;
  return `${sidebar}${scheme === 'dark' ? '99' : 'f2'}`;
}

// Muted and secondary text step down from the foreground but never below the
// contrast they must keep. Near-white dark-theme text has headroom, so it steps
// by a fixed amount; a near-black light-theme foreground has none below it, so
// it fades toward the surface exactly as far as the floor allows.
function textTone(fg: string, ground: string, scheme: Scheme, darkStep: number, floor: number) {
  if (scheme === 'light') return mixToContrast(fg, ground, floor);
  const stepped = adjustColor(fg, -darkStep);
  return contrastRatio(stepped, ground) >= floor ? stepped : mixToContrast(fg, ground, floor);
}

// The accent at the scheme's resting alpha, raised in 5% steps only as far as a
// focus indicator's 3:1 needs: a coloured accent needs more than a neutral one.
// An accent close to the surfaces (a near-white Quick accent on a light theme)
// never gets there, so the ring falls back to the text colour, which always can.
function focusRingColor(accent: string, fg: string, ground: string, restingAlpha: number): string {
  return (
    ringAtContrast(accent, ground, restingAlpha) ?? ringAtContrast(fg, ground, restingAlpha) ?? fg
  );
}

function ringAtContrast(color: string, ground: string, restingAlpha: number): string | undefined {
  for (let percent = Math.round(restingAlpha * 100); percent <= 100; percent += 5) {
    const alpha = percent / 100;
    if (contrastRatio(mixHex(ground, color, alpha), ground) >= FOCUS_RING_CONTRAST) {
      return withAlpha(color, alpha);
    }
  }
  return undefined;
}

function hardestSurface(fg: string, surfaces: string[]): string {
  return surfaces.reduce((hardest, surface) =>
    contrastRatio(fg, surface) < contrastRatio(fg, hardest) ? surface : hardest,
  );
}

export function isDarkCanvas(bg: string): boolean {
  return colorLuminance(bg) < 0.4;
}

// A black page whose panel tone is too close to it to tell the two apart. A
// panel colour anyone can see keeps its sidebar.
function isBlackWindow({ bg, surface }: { bg: string; surface: string }): boolean {
  return bg === '#000000' && contrastRatio(surface, bg) < 1.1;
}

/**
 * The left sidebar's fill. A dark one takes the panel tone, except in a black
 * window, where it is the page. A light one sits a shade below the canvas, like
 * paper under a page, so the reading area stays the brightest region.
 */
export function sidebarColor(theme: { bg: string; surface: string }): string {
  if (!isDarkCanvas(theme.bg)) return adjustColor(theme.bg, -6);
  return isBlackWindow(theme) ? theme.bg : theme.surface;
}

// One rung of the tint ramp (hover, selection, user bubbles, code blocks).
//
// Dark presets keep headroom above their surface, so each rung lightens it and
// the ramp reads bg < surface < elevated < active. Light presets put the
// surface ABOVE the canvas with nothing left above it, so their rungs step
// darker, measured from the canvas: stepping down from the surface would land
// the first rung back on the canvas and make every tint vanish.
export function surfaceStep(theme: { bg: string; surface: string }, rung: Rung): string {
  return isDarkCanvas(theme.bg)
    ? adjustColor(theme.surface, RUNG_STEPS.dark[rung])
    : adjustColor(theme.bg, -RUNG_STEPS.light[rung]);
}

export function elevatedSurfaceColor(theme: { bg: string; surface: string }): string {
  return surfaceStep(theme, 'elevated');
}

// Floating layers (composer, menus, popovers, tooltips, toasts) need the
// opposite direction from the tint ramp on light themes: a darker rung reads as
// a grey hole in the page, so they lift to near-white and rely on the shadow's
// ring for their edge. Dark themes already lighten upward, so they share the
// elevated rung.
export function raisedSurfaceColor(theme: { bg: string; surface: string }): string {
  return isDarkCanvas(theme.bg)
    ? elevatedSurfaceColor(theme)
    : mixHex(theme.surface, '#ffffff', 0.6);
}

/**
 * A status shade pushed away from the surface (toward black on a light one,
 * white on a dark one) only as far as AA on that surface demands. A shade that
 * already reads comes back unchanged, so only the presets that need it shift.
 */
function readableStatusColor(hex: string, ground: string): string {
  const extreme =
    contrastRatio('#000000', ground) > contrastRatio('#ffffff', ground) ? '#000000' : '#ffffff';
  return pullToContrast(hex, extreme, ground, AA_TEXT);
}

// Blend `hex` toward `pull` only as far as `ratio` contrast against `ground`
// needs, so a shade that already reads comes back unchanged.
function pullToContrast(hex: string, pull: string, ground: string, ratio: number): string {
  if (contrastRatio(hex, ground) >= ratio) return hex;
  let fails = 0;
  let reads = 1;
  for (let i = 0; i < 12; i++) {
    const middle = (fails + reads) / 2;
    if (contrastRatio(mixHex(hex, pull, middle), ground) >= ratio) reads = middle;
    else fails = middle;
  }
  return mixHex(hex, pull, reads);
}

// Blend `hex` as far toward `target` as `ratio` contrast against `target`
// allows. Contrast falls monotonically as the blend approaches the target, so a
// bisection finds the quietest tone that still reads. Returns `hex` unchanged
// when even the unblended color cannot reach the ratio.
function mixToContrast(hex: string, target: string, ratio: number): string {
  let readable = 0;
  let faded = 1;
  for (let i = 0; i < 12; i++) {
    const middle = (readable + faded) / 2;
    if (contrastRatio(mixHex(hex, target, middle), target) >= ratio) readable = middle;
    else faded = middle;
  }
  return mixHex(hex, target, readable);
}

function rgbChannels(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function toHex(channels: number[]): string {
  return `#${channels.map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')).join('')}`;
}

function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = rgbChannels(hex);
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

// Perceptual-ish luminance (0 = black, 1 = white), used to tell dark canvases
// from light ones.
function colorLuminance(hex: string): number {
  const [r, g, b] = rgbChannels(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function adjustColor(hex: string, lighten: number): string {
  return toHex(rgbChannels(hex).map((n) => n + lighten));
}

// Blend `hex` toward `target` by t (0..1).
export function mixHex(hex: string, target: string, t: number): string {
  const to = rgbChannels(target);
  return toHex(rgbChannels(hex).map((n, i) => Math.round(n * (1 - t) + to[i] * t)));
}

// sRGB channel -> linear-light value, for WCAG contrast checks.
function linearChannel(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// WCAG relative luminance (0 = black, 1 = white).
export function relativeLuminance(hex: string): number {
  const [r, g, b] = rgbChannels(hex).map(linearChannel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// WCAG contrast ratio between two hex colors (1..21).
export function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}
