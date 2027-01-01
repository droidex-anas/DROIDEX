import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import type { ImageLightboxProps } from './ImageLightboxContent';
import { named } from '../../lib/lazyNamed';

// Zoom, pan and saving load with the first opened image, not with the transcript.
const ImageLightboxContent = lazy(
  named(() => import('./ImageLightboxContent'), 'ImageLightboxContent'),
);

/**
 * The full view of an image, wherever its thumbnail is: zoom and pan, copy,
 * download, then Escape or a backdrop click to leave. Given `pages`, it steps
 * through the images shown with it; given `onCrop`, it can crop the image.
 *
 * Portalled to the body like every other overlay in the app: the thumbnails
 * that open it live inside animated (transformed) transcript rows, and a
 * transformed ancestor becomes the containing block for `position: fixed`, so
 * rendering in place would pin the overlay inside a chat bubble.
 */
export function ImageLightbox(props: ImageLightboxProps) {
  return createPortal(
    <Suspense fallback={null}>
      <ImageLightboxContent {...props} />
    </Suspense>,
    document.body,
  );
}
