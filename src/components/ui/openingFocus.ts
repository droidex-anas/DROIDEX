import { TOUCH_QUERY } from '../../hooks/useViewportLayout';
import { FOCUSABLE_SELECTOR } from '../../lib/focusTrap';

const TEXT_ENTRY =
  'input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"])';

/** A field that raises the on-screen keyboard while it has focus. */
export function isTextEntry(element: Element): boolean {
  return element.matches(TEXT_ENTRY);
}

/**
 * Where a modal layer puts focus as it opens: its first enabled control, or
 * on touch the panel itself. Focusing a field there raises the on-screen
 * keyboard over the layer the finger came to use; a tap on the field asks for
 * it instead.
 */
export function openingFocusTarget(panel: HTMLElement): HTMLElement {
  if (window.matchMedia(TOUCH_QUERY).matches) return panel;
  const first = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
    (element) => element.tabIndex >= 0,
  );
  return first ?? panel;
}

/**
 * Moves focus into a layer that just opened, unless its content already took
 * it as it mounted (a menu's checked item, an autoFocus button). On touch a
 * field that focused itself gives way too, for the keyboard's sake.
 */
export function focusOpenedLayer(panel: HTMLElement, preferred?: HTMLElement | null): void {
  const active = document.activeElement;
  const touch = window.matchMedia(TOUCH_QUERY).matches;
  const keep = active !== null && panel.contains(active) && !(touch && isTextEntry(active));
  if (keep) return;
  (preferred ?? openingFocusTarget(panel)).focus({ preventScroll: true });
}
