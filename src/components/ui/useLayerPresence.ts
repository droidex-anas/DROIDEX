import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { prefersReducedMotion, TRANSITION } from '../../lib/motion';

type LayerState = 'open' | 'closing' | 'closed';

// Keeps a floating layer mounted while it fades out after closing (feel.md:
// quicker than it came, and a fade only), then unmounts it. While it fades it
// shows what it showed last, since the caller may already have cleared the
// state it rendered from. With reduced motion, or when `fades` is false, it
// unmounts at once, mid-fade included.
export function useLayerPresence<T>(
  open: boolean,
  layerRef: RefObject<HTMLElement | null>,
  content: T,
  fades = true,
): { state: LayerState; content: T } {
  const [state, setState] = useState<LayerState>(open ? 'open' : 'closed');
  let next = state;
  if (open) next = 'open';
  else if (state !== 'closed') next = fades && !prefersReducedMotion() ? 'closing' : 'closed';
  if (next !== state) setState(next);

  const shown = useRef(content);
  if (open) shown.current = content;

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (next !== 'closing' || !layer) return;
    const fade = layer.animate(
      { opacity: 0 },
      { duration: TRANSITION.close.duration * 1000, easing: 'ease-in', fill: 'forwards' },
    );
    fade.onfinish = () => {
      setState('closed');
    };
    // Reopened during the fade, it plays back from where it got to. (When the
    // fade finished or the caller unmounted the layer, it is leaving the
    // document in this same commit.)
    return () => {
      fade.onfinish = () => {
        fade.cancel();
      };
      fade.reverse();
    };
  }, [next, layerRef]);

  return { state: next, content: shown.current };
}
