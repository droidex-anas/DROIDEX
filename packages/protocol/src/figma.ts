// A Figma frame as main reads it from Figma's API, reduced to what a frame's
// JSX can draw. Main resolves colours, gradients and pictures; vector shapes
// arrive already rendered as canvas images.

/** `#rrggbb` or `#rrggbbaa`. */
export type FigmaColor = string;

export type FigmaFill =
  | { kind: 'solid'; color: FigmaColor }
  /** CSS angle in degrees, stops at 0–1. */
  | { kind: 'linear'; angle: number; stops: { color: FigmaColor; position: number }[] }
  | { kind: 'image'; assetId: string; fit: 'cover' | 'contain'; opacity: number };

export interface FigmaShadow {
  inset: boolean;
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: FigmaColor;
}

export interface FigmaStroke {
  color: FigmaColor;
  weight: number;
  align: 'inside' | 'center' | 'outside';
}

/** Figma's layout sizing on one axis. */
export type FigmaSizing = 'fixed' | 'hug' | 'fill';

/**
 * How a layer placed by position follows its parent's edges on one axis:
 * pinned to the start (left, top), the end, the centre, both edges, or scaled.
 */
export type FigmaConstraint = 'start' | 'end' | 'center' | 'stretch' | 'scale';

export interface FigmaAutoLayout {
  direction: 'row' | 'column';
  gap: number;
  /** Top, right, bottom, left. */
  padding: [number, number, number, number];
  justify: 'start' | 'center' | 'end' | 'between';
  align: 'start' | 'center' | 'end' | 'baseline';
  wrap: boolean;
}

interface FigmaNodeBase {
  name: string;
  /** Relative to the parent's box. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Positioned on its own inside an auto layout parent. */
  absolute: boolean;
  /**
   * Figma's sizing on each axis for a layer inside an auto layout, and for
   * text outside one (from its auto resize); null for any other layer, which
   * keeps its size.
   */
  sizing: { width: FigmaSizing; height: FigmaSizing } | null;
  /** Where the layer is placed by position rather than by an auto layout; null otherwise. */
  constraints: { horizontal: FigmaConstraint; vertical: FigmaConstraint } | null;
  opacity: number;
}

export interface FigmaBox extends FigmaNodeBase {
  kind: 'box';
  layout: FigmaAutoLayout | null;
  fills: FigmaFill[];
  stroke: FigmaStroke | null;
  /** Top left, top right, bottom right, bottom left; 'full' for an ellipse. */
  radius: [number, number, number, number] | 'full';
  shadows: FigmaShadow[];
  clips: boolean;
  children: FigmaNode[];
}

export interface FigmaText extends FigmaNodeBase {
  kind: 'text';
  characters: string;
  color: FigmaColor | null;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  italic: boolean;
  /** Pixels, or null for the font's own. */
  lineHeight: number | null;
  letterSpacing: number;
  align: 'left' | 'center' | 'right' | 'justify';
  textCase: 'none' | 'upper' | 'lower' | 'title';
  decoration: 'none' | 'underline' | 'strikethrough';
}

/** A vector shape or icon Figma rendered as an SVG, now a canvas image. */
export interface FigmaPicture extends FigmaNodeBase {
  kind: 'picture';
  assetId: string;
}

export type FigmaNode = FigmaBox | FigmaText | FigmaPicture;

/** One WOFF2 file of a font the frame's text is set in, as Google Fonts serves it. */
export interface FigmaFont {
  family: string;
  italic: boolean;
  /** The weights it draws, from and to: equal for a static face. */
  weight: [number, number];
  /** The CSS `unicode-range` it covers. */
  unicodeRange: string;
  /** Base64. */
  woff2: string;
}

/** The frame a Figma link names, ready to seed a canvas frame. */
export interface FigmaImport {
  link: string;
  root: FigmaBox;
  fonts: FigmaFont[];
  /** Families its text uses that could not be embedded. */
  missingFonts: string[];
}
