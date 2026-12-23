import type { Transition } from 'framer-motion';
import { EASE_SMOOTH_OUT } from '../../lib/motion';

/**
 * Open motion of the full-window image viewer. Short expo fade; the content
 * adds a small scale on top of it.
 *
 * Under reduced motion the scale is dropped and only the fade remains, which is
 * what the setting asks for: no movement, still a state change the eye can
 * follow.
 */
export const IMAGE_VIEWER_TRANSITION: Transition = {
  duration: 0.18,
  ease: EASE_SMOOTH_OUT,
};

export function imageViewerContentMotion(reduceMotion: boolean | null) {
  return {
    initial: { opacity: 0, scale: reduceMotion ? 1 : 0.97 },
    animate: { opacity: 1, scale: 1 },
    transition: IMAGE_VIEWER_TRANSITION,
  };
}
