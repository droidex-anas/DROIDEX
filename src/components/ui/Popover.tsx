import {
  Fragment,
  useContext,
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useMergeRefs, type Placement } from '@floating-ui/react';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { wrapTabFocus } from '../../lib/focusTrap';
import { cn } from './cn';
import { FloatingLayerRoot } from './floatingLayerRoot';
import { focusOpenedLayer } from './openingFocus';
import { LazySheet } from './LazySheet';
import { useDismiss } from './useDismiss';
import { useLayerPresence } from './useLayerPresence';
import { usePopoverPosition, type AnchorPoint } from './usePopoverPosition';

export interface PopoverProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  ref?: Ref<HTMLDivElement>;
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  /** Open at this viewport point (a right-click); the anchor still takes
   * focus back on close. A press on the anchor then dismisses too. */
  anchorPoint?: AnchorPoint;
  /** Position against this element instead of the anchor, when the anchor
   * moves while the layer is open; the anchor still toggles it and takes
   * focus back. */
  alignRef?: RefObject<HTMLElement | null>;
  /** Accessible name of the layer. */
  label: string;
  placement?: Placement;
  /** Gap between the anchor and layer in CSS pixels. */
  offsetPx?: number;
  /** Move focus into the layer when it opens; false for hover-opened submenus. */
  autoFocus?: boolean;
  /** Content width in CSS pixels or CSS length; omit to size to the content. */
  width?: number | string;
  children: ReactNode;
}

// The floating layer for menus, pickers and option lists: positioned against
// its anchor, portaled to <body> (or above the Dialog it opens from) so no
// ancestor clips it, closed by Escape, a press outside or the anchor scrolling
// away, with focus kept inside while open and handed back to the anchor on
// close, before it fades out. The caller's trigger opens it. On a phone the
// same content opens in a bottom Sheet instead, which owns dismissal and the
// exit; the content keeps its keys and focus handling.
export function Popover({
  ref,
  open,
  onClose,
  anchorRef,
  anchorPoint,
  alignRef,
  label,
  placement = 'bottom-start',
  offsetPx = 4,
  autoFocus = true,
  width,
  className,
  style,
  onKeyDown,
  onMouseDown,
  children,
  ...rest
}: PopoverProps) {
  // React routes a press inside a nested layer (a menu opened from this panel,
  // portaled beside it) through this panel too, so it does not dismiss it.
  const insidePressRef = useRef<Event | null>(null);
  const { phone } = useViewportLayout();
  // A pointer-opened layer has no trigger that toggles it, so any press
  // outside it, the right-clicked anchor included, dismisses it.
  const panelRef = useDismiss(
    open && !phone,
    onClose,
    anchorPoint ? undefined : anchorRef,
    insidePressRef,
  );
  // On a phone the panel mounts when the lazy Sheet chunk arrives, possibly
  // openings later; the focus effect below keys on the element, not the
  // opening, so it runs when the panel actually exists.
  const [panelElement, setPanelElement] = useState<HTMLElement | null>(null);
  const mergedRef = useMergeRefs([panelRef, ref, setPanelElement]);
  const presence = useLayerPresence(open, panelRef, { children, anchorPoint }, !phone);
  // Reopened while the last opening still fades, the content starts afresh,
  // as it does from closed: no search, highlight or pending choice carries over.
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) });
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: presence.state !== 'closed' && !phone,
    anchorRef: alignRef ?? anchorRef,
    anchorPoint: presence.content.anchorPoint,
    placement,
    offsetPx,
  });

  // floating-ui keeps the last opening's middleware data while closed, so
  // only trust `anchorHidden` once this opening has been positioned.
  useEffect(() => {
    if (open && isPositioned && anchorHidden) onClose();
  }, [open, isPositioned, anchorHidden, onClose]);

  // If focus is inside the panel when it closes (Escape from a search input,
  // an activated row unmounting), it would fall to <body> once the panel goes;
  // hand it back to the anchor at once instead, not after the fade. Containment
  // is tracked live via focusin, since a caller unmounting the popover clears
  // panelRef first. A close by an outside press moves focus to the pressed
  // target first, clears the flag, and does not steal focus back. A panel
  // still in the document and not closing has not closed (StrictMode
  // replaying the effect), so its content keeps focus.
  const focusInsideRef = useRef(false);
  useEffect(() => {
    const panel = panelElement;
    if (!open || !panel) return;
    const track = () => {
      focusInsideRef.current = panel.contains(document.activeElement);
    };
    track();
    if (autoFocus) {
      // Nothing inside took focus (an autoFocus input, a menu): move it in so
      // the first Tab is trapped rather than walking out of the portal. Items
      // out of the tab order are skipped; Menu focuses its own.
      focusOpenedLayer(panel);
      track();
    }
    document.addEventListener('focusin', track);
    const anchor = anchorRef.current;
    return () => {
      document.removeEventListener('focusin', track);
      const closed = !panel.isConnected || panel.getAttribute('data-state') === 'closing';
      if (focusInsideRef.current && closed) anchor?.focus();
      focusInsideRef.current = false;
    };
  }, [open, anchorRef, panelElement, autoFocus]);

  // The portal escapes the trigger's DOM order, so Tab would otherwise walk
  // out of the open panel into whatever follows <body>; wrap focus instead.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (!event.defaultPrevented) wrapTabFocus(event, panelRef.current);
  };

  const layerRoot = useContext(FloatingLayerRoot);

  if (phone) {
    return (
      <LazySheet open={open} onClose={onClose} aria-label={label}>
        <div
          ref={mergedRef}
          // The sheet carries the name; content with a role of its own (a
          // menu) needs it too.
          aria-label={rest.role ? label : undefined}
          tabIndex={-1}
          {...rest}
          onKeyDown={handleKeyDown}
          onMouseDown={onMouseDown}
          style={style}
          className={cn('flex min-h-0 flex-col outline-none', className)}
        >
          <Fragment key={opening.count}>{children}</Fragment>
        </div>
      </LazySheet>
    );
  }
  // A static render (renderToStaticMarkup) has no <body> to portal into.
  if (presence.state === 'closed' || typeof document === 'undefined') return null;
  return createPortal(
    <div
      ref={setFloating}
      style={floatingStyles}
      className="z-popover"
      inert={presence.state === 'closing'}
    >
      <div
        ref={mergedRef}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        data-side={side}
        data-state={presence.state}
        {...rest}
        onKeyDown={handleKeyDown}
        onMouseDown={(event) => {
          onMouseDown?.(event);
          insidePressRef.current = event.nativeEvent;
        }}
        style={{ ...style, width }}
        className={cn(
          'floating-layer flex flex-col overflow-hidden rounded-lg bg-raised shadow-lg outline-none',
          isPositioned ? 'floating-layer-enter' : 'opacity-0',
          className,
        )}
      >
        <Fragment key={opening.count}>{presence.content.children}</Fragment>
      </div>
    </div>,
    layerRoot ?? document.body,
  );
}
