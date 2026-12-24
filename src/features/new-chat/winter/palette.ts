import { isDarkCanvas, mixHex } from '../../../lib/themeTokens';
import { artPalette } from '../halftone';

/**
 * The scene's tones for one theme and harness. On a dark canvas the dots are
 * light, so snow is bright and the trees are dim. On a light canvas the dots
 * are ink, so snow is bare paper under a few shadows and the trees are dark.
 */
export interface WinterPalette {
  dark: boolean;
  /** Neutral tones, quiet to strong, as canvas pixels. */
  snow: number[];
  /** The harness's own tones, quiet to strong, as canvas pixels. */
  light: number[];
  /** The harness's tones as artPalette gives them, for a whole dithered field. */
  sky: ReturnType<typeof artPalette>;
  /** The neutral and harness tones as CSS colours, for what is drawn in the air. */
  canvas: string;
  flake: string;
  ball: string[];
  spark: string;
  ember: string;
}

function pixel([red, green, blue]: readonly number[]): number {
  return ((255 << 24) | (blue << 16) | (green << 8) | red) >>> 0;
}

function css([red, green, blue]: readonly number[]): string {
  return `rgb(${String(red)} ${String(green)} ${String(blue)})`;
}

export function winterPalette(theme: { bg: string; fg: string }, hue: string): WinterPalette {
  const dark = isDarkCanvas(theme.bg);
  const neutral = artPalette(theme.fg, theme.bg);
  const harness = artPalette(hue, theme.bg);
  return {
    dark,
    snow: neutral.map(pixel),
    light: harness.map(pixel),
    sky: harness,
    canvas: theme.bg,
    flake: dark ? theme.fg : mixHex(theme.fg, theme.bg, 0.35),
    ball: neutral.map(css),
    spark: css(harness[3]),
    ember: css(harness[dark ? 5 : 4]),
  };
}
