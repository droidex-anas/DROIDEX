import { useEffect, useRef, useState } from 'react';
import { useTip } from './useTip';

interface Target {
  key: number;
  element: HTMLElement;
  /** Nothing to add to what the element already shows. */
  label: string | null;
  byKeyboard: boolean;
  over: boolean;
}

// The one hover tip of the app, for every control that names itself with a
// `title`, or with only an icon and an `aria-label`. The system's own tip looks
// like another app's and cannot be timed, so while the pointer or the keyboard
// is on a control its `title` is held here and shown the way `Tooltip` does.
// A control inside a `Tooltip`, or anything else that shows its own hint and is
// marked `data-tooltip`, keeps that one.
export function HoverTips() {
  const [target, setTarget] = useState<Target | null>(null);

  useEffect(() => {
    let held: HeldControl | null = null;
    // Pressed, a control has said enough until the pointer comes back to it.
    let pressed: HTMLElement | null = null;
    let key = 0;

    const leave = () => {
      if (!held) return;
      held.release();
      held = null;
      setTarget((last) => last && { ...last, over: false });
    };
    const enter = (from: EventTarget | null, byKeyboard: boolean) => {
      if (!(from instanceof Element)) return;
      const next = controlAt(from);
      // Still on the held control, whose `title` is not there to be found, and
      // not on another one inside it.
      const element = held?.element;
      if (element?.contains(from) && (!next || next.contains(element))) return;
      leave();
      if (next && next === pressed) return;
      pressed = null;
      if (!next) return;
      key += 1;
      const target = { key, element: next, byKeyboard, over: true };
      held = holdControl(next, (label) => {
        setTarget({ ...target, label });
      });
    };
    const onPointerDown = () => {
      pressed = held?.element ?? pressed;
      leave();
    };
    const onPointerOver = (event: PointerEvent) => {
      // A press is under way: a drag, a resize or a text selection.
      if (event.buttons === 0) enter(event.target, false);
    };
    const onFocusIn = (event: FocusEvent) => {
      // A click focuses too; only keyboard focus shows a tip.
      if (event.target instanceof Element && event.target.matches(':focus-visible')) {
        enter(event.target, true);
      }
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(held?.element ?? null)) leave();
    };
    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', leave);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      leave();
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', leave);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, []);

  if (!target?.label) return null;
  const { key, label, ...rest } = target;
  return <Tip key={key} label={label} {...rest} />;
}

function Tip({ element, label, byKeyboard, over }: Omit<Target, 'key'> & { label: string }) {
  const anchorRef = useRef<HTMLElement | null>(element);
  const tip = useTip({ label, anchorRef, describedRef: anchorRef, placement: 'top' });
  const { show, scheduleShow, scheduleHide } = tip;
  const actions = useRef({ show, scheduleShow, scheduleHide });
  useEffect(() => {
    if (!over) actions.current.scheduleHide();
    else if (byKeyboard) actions.current.show();
    else actions.current.scheduleShow();
  }, [over, byKeyboard]);
  return tip.layer;
}

// The nearest element that carries a tip of its own.
function controlAt(from: Element): HTMLElement | null {
  const found = from.closest('[title]:not([title=""], iframe), button[aria-label]');
  if (!(found instanceof HTMLElement) || found.closest('[data-tooltip]')) return null;
  if (found.title) return found;
  // A switch or an open menu is already explained by what stands beside it.
  const explained = found.role === 'switch' || found.ariaExpanded === 'true';
  return explained || found.textContent.trim() ? null : found;
}

interface HeldControl {
  element: HTMLElement;
  release: () => void;
}

// Blanks the control's `title`, so the system shows nothing, and reports what
// its tip should say, now and whenever a render renames it (Mute, then Unmute).
// `release` puts the title back, unless a render took it away meanwhile.
function holdControl(element: HTMLElement, onLabel: (label: string | null) => void): HeldControl {
  let title: string | null = null;
  // The name given to a control that had only its `title` for one.
  let lentName: string | null = null;
  const takeBackName = () => {
    if (lentName !== null && element.ariaLabel === lentName) element.ariaLabel = null;
    lentName = null;
  };
  const read = () => {
    const current = element.getAttribute('title');
    if (current !== '') title = current;
    if (title) element.title = '';
    takeBackName();
    onLabel(title ? titleTip(element, title) : element.ariaLabel);
    if (title && !element.ariaLabel && !element.textContent.trim()) {
      element.ariaLabel = title;
      lentName = title;
    }
    // Only a render's changes count, not the ones made here.
    observer.takeRecords();
  };
  const observer = new MutationObserver(read);
  observer.observe(element, { attributeFilter: ['title', 'aria-label'] });
  read();
  return {
    element,
    release: () => {
      observer.disconnect();
      takeBackName();
      if (title && element.getAttribute('title') === '') element.title = title;
    },
  };
}

// A `title` that repeats what stands there says something only once that is cut off.
function titleTip(element: HTMLElement, title: string): string | null {
  const cutOff = () =>
    [element, ...element.querySelectorAll('*')].some(
      (part) => part.scrollWidth > part.clientWidth + 1,
    );
  return !element.textContent.includes(title.trim()) || cutOff() ? title.trim() : null;
}
