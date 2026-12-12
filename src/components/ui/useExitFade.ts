import { useLayoutEffect, type RefObject } from 'react';
import { prefersReducedMotion } from '../../lib/motion';

// Unmounting closes a modal layer (Dialog, Sheet), and React removes it at
// once, so the exit fades an inert copy of its last frame. Callers then need
// no AnimatePresence, however they mount the layer.
export function useExitFade(layerRef: RefObject<HTMLElement | null>, durationMs: number): void {
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    return () => {
      if (prefersReducedMotion()) return;
      const copy = placeExitCopy(layer);
      queueMicrotask(() => {
        // Still in the document: StrictMode replaying the effect, or a
        // Suspense boundary hiding the layer, rather than a close.
        if (layer.isConnected) {
          copy.remove();
          return;
        }
        const fade = copy.animate(
          { opacity: 0 },
          { duration: durationMs, easing: 'ease-in', fill: 'forwards' },
        );
        fade.onfinish = () => {
          copy.remove();
        };
      });
    };
  }, [layerRef, durationMs]);
}

// An inert copy of the layer placed beside it, scrolled where the layer is (a
// clone starts at the top) and without ids, which the document must not repeat.
function placeExitCopy(layer: HTMLElement): HTMLElement {
  const copy = layer.cloneNode(true) as HTMLElement;
  copy.inert = true;
  layer.after(copy);
  const copies = copy.querySelectorAll('*');
  layer.querySelectorAll('*').forEach((original, index) => {
    const element = copies.item(index);
    if (original.scrollTop || original.scrollLeft) {
      element.scrollTo(original.scrollLeft, original.scrollTop);
    }
    element.removeAttribute('id');
  });
  return copy;
}
