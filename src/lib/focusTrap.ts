// An inert part, such as a film of the app's own controls, takes no focus.
export const FOCUSABLE_SELECTOR =
  ':is(button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])):not([inert], [inert] *)';

// aria-modal contract: Tab cycles inside the dialog. Focus on the dialog
// itself (a click on non-focusable content) or outside it wraps to the edges
// instead of walking into the page behind the scrim.
export function wrapTabFocus(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  dialog: HTMLElement | null,
): void {
  if (event.key !== 'Tab' || !dialog) return;
  const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.tabIndex >= 0,
  );
  // Every control disabled (work pending): Tab stays on the dialog.
  if (focusables.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = dialog.ownerDocument.activeElement;
  const outsideTabOrder = !focusables.some((element) => element === active);
  if (event.shiftKey && (active === first || outsideTabOrder)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || outsideTabOrder)) {
    event.preventDefault();
    first.focus();
  }
}
