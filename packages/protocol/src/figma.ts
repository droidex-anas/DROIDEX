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

/** How a child of an auto layout sizes on each axis; null outside one. */
export type FigmaSizing = 'fixed' | 'hug' | 'fill';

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
  sizing: { width: FigmaSizing; height: FigmaSizing } | null;
  opacity: number;
}

export interface FigmaBox extends FigmaNodeBase {
  kind: 'box';
  layout: FigmaAutoLayout | null;
  fills: FigmaFill[];
  stroke: FigmaStroke | null;
  /** Top left, top right, bottom right, bottom left; null for an ellipse's full round. */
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

/** The frame a Figma link names, ready to seed a canvas frame. */
export interface FigmaImport {
  link: string;
  root: FigmaBox;
}
