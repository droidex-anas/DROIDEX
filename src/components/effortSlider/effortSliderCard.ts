import type { CSSProperties } from 'react';
import type { ReasoningEffort } from '@droidex/protocol';
import type { EffortSliderLevel } from './effortSliderElement';

// The card is already the surface, so the slider's own panel stays flat and
// fills the card at the app's type scale instead of scaling with its width.
export const CARD_SLIDER_STYLE = {
  '--effort-unit': '1px',
  '--effort-width': '100%',
  '--effort-padding': '8px 4px 4px',
  '--effort-surface': 'transparent',
  '--effort-border': 'transparent',
  '--effort-shadow': 'none',
  '--effort-text': 'var(--text)',
  '--effort-muted': 'var(--text-muted)',
  '--effort-rail': 'var(--active)',
  '--effort-tick': 'color-mix(in srgb, var(--text) 22%, transparent)',
  '--effort-fill': 'color-mix(in srgb, var(--text) 45%, transparent)',
  '--effort-accent': 'var(--ultra, #a392e5)',
} as CSSProperties;

// The slider speaks the chip's vocabulary (Xhigh, not Extra).
export function effortSliderLevels(efforts: readonly ReasoningEffort[]): EffortSliderLevel[] {
  return efforts.map((effort) => ({
    value: effort,
    label: effort.charAt(0).toUpperCase() + effort.slice(1),
  }));
}
