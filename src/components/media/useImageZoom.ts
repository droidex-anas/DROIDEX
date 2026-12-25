import { useEffect, useState, type RefObject } from 'react';
import { useZoomPan, ZOOM_STEP } from './useZoomPan';

// Zoom tops out at eight screen pixels per image pixel.
const MAX_PIXEL_ZOOM = 8;

// The fitted image's drawn width over its pixel width, so the zoom readout says
// 100% at actual size rather than at fit. Re-measured as its box resizes.
function useFitRatio(
  imageRef: RefObject<HTMLImageElement | null>,
  src: string,
  enabled: boolean,
): number {
  const [ratio, setRatio] = useState(1);
  useEffect(() => {
    const image = imageRef.current;
    if (!image || !enabled) return;
    const observer = new ResizeObserver(() => {
      if (image.naturalWidth > 0) setRatio(image.clientWidth / image.naturalWidth);
    });
    observer.observe(image);
    return () => {
      observer.disconnect();
    };
  }, [enabled, imageRef, src]);
  return enabled ? ratio : 1;
}

/** Zoom and pan for one picture, read in its own pixels. Another `src` starts from a fresh view. */
export function useImageZoom({
  stageRef,
  contentRef,
  imageRef,
  src,
  vector,
  enabled,
}: {
  stageRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  imageRef: RefObject<HTMLImageElement | null>;
  src: string;
  // A drawing has no pixel size, so its readout stays relative to the fit.
  vector: boolean;
  enabled: boolean;
}) {
  const fitRatio = useFitRatio(imageRef, src, !vector);
  const zoom = useZoomPan({ stageRef, contentRef, enabled, maxScale: MAX_PIXEL_ZOOM / fitRatio });
  const [shownSrc, setShownSrc] = useState(src);
  if (shownSrc !== src) {
    setShownSrc(src);
    zoom.reset();
  }
  return { ...zoom, percent: Math.round(zoom.scale * fitRatio * 100) };
}

/** Zooms for + − and 0; false for any other key. */
export function zoomForKey(
  key: string,
  { zoomBy, reset }: { zoomBy: (factor: number) => void; reset: () => void },
): boolean {
  if (key === '+' || key === '=') zoomBy(ZOOM_STEP);
  else if (key === '-') zoomBy(1 / ZOOM_STEP);
  else if (key === '0') reset();
  else return false;
  return true;
}
