// The motion scale (docs/design-system/feel.md), for Motion code. CSS reads the
// same values from the variables at the top of src/index.css; keep the two in
// step.

// Smooth out: anything that moves or opens.
export const EASE_SMOOTH_OUT = [0.22, 1, 0.36, 1] as const;

// The Remote gates' entrances.
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;

export const TRANSITION = {
  // Hover, colour and icon swaps.
  quick: { duration: 0.15, ease: 'easeOut' },
  // Menus, popovers and tooltips arriving.
  open: { duration: 0.14, ease: EASE_SMOOTH_OUT },
  // The same leaving: faster than they came, and a fade only.
  close: { duration: 0.09, ease: 'easeIn' },
  // Panels, sheets, expand and collapse.
  move: { duration: 0.25, ease: EASE_SMOOTH_OUT },
} as const;

// Springs keep their velocity when reversed half-way, so anything that can
// reverse uses one.
export const SPRING = {
  // Press, hover lift, toggles, sliding thumbs.
  press: { type: 'spring', stiffness: 520, damping: 38 },
  // Panels and other long travels.
  panel: { type: 'spring', stiffness: 400, damping: 40 },
} as const;

// Read when a motion starts, so a change to the system setting applies to the
// next one.
export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// The phone sheet's slide: in on an iOS-sheet ease with no overshoot, out
// faster and easing in (docs/design-system/components/Sheet.md). Duration
// tweens, not springs: the browser can composite a tween while the sheet's
// content still mounts, where a spring's per-frame JavaScript stalls with it.
export const SHEET_SLIDE = {
  openMs: 300,
  closeMs: 200,
  easeOpen: 'cubic-bezier(0.32, 0.72, 0, 1)',
  easeClose: 'cubic-bezier(0.32, 0, 0.67, 0)',
} as const;
