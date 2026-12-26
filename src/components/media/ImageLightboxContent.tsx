import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Picture,
  CircleCheckFilled,
  Copy,
  Crop,
  Download,
  Minus,
  PanelRight,
  Plus,
} from '@droidex/icons';
import { wrapTabFocus } from '../../lib/focusTrap';
import type { CropRect } from '../../lib/images';
import { pushEscapeLayer } from '../ui/escapeStack';
import { useCopyImage } from './copyImage';
import { CropOverlay } from './CropOverlay';
import { downloadImage } from './downloadImage';
import { CropControls, useImageCrop } from './ImageCrop';
import { IMAGE_VIEWER_TRANSITION, imageViewerContentMotion } from './imageViewerMotion';
import { useImageZoom, zoomForKey } from './useImageZoom';
import { ZOOM_STEP } from './useZoomPan';
import {
  ViewerCloseButton,
  ViewerPager,
  ViewerToolbar,
  ViewerToolbarButton,
  ViewerToolbarDivider,
  type ViewerPages,
} from './viewerChrome';

export interface ImageLightboxProps {
  src: string;
  label: string;
  // A diagram has no pixel size worth keeping, so it grows to fill the view on
  // a canvas of its own instead of floating, transparent, over the backdrop.
  vector?: boolean;
  onClose: () => void;
  // Set when the image may be cropped, with the selection in its own pixels.
  onCrop?: (rect: CropRect) => Promise<void>;
  // Set when the image is one of several opened together.
  pages?: ViewerPages;
  // Set when it can go on in the side panel, given the picture as it stands.
  onOpenBeside?: (picture: HTMLImageElement) => void;
}

export function ImageLightboxContent({
  src,
  label,
  vector = false,
  onClose,
  onCrop,
  pages,
  onOpenBeside,
}: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const reduceMotion = useReducedMotion();
  const crop = useImageCrop(imageRef, onCrop);
  const canZoom = !failed && !crop.active;
  const zoom = useImageZoom({ stageRef, contentRef, imageRef, src, vector, enabled: canZoom });
  const { zoomBy, reset } = zoom;
  const zoomPercent = String(zoom.percent);
  // Another picture takes its place at once: only opening the viewer is animated.
  const [shownSrc, setShownSrc] = useState(src);
  const [stepped, setStepped] = useState(false);
  if (shownSrc !== src) {
    setShownSrc(src);
    setStepped(true);
    setFailed(false);
  }
  const canCopy = !/^blob:/i.test(src);
  const { copied, copy } = useCopyImage(src);

  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  // Escape closes only the topmost layer: a spec behind this viewer stays
  // open, and the viewer's unmount returns focus to the image inside it. The
  // layer is pushed once per mount so a caller's new `onClose` on a rerender
  // does not move it above a later layer such as a focused toast.
  const close = useEffectEvent(() => {
    if (crop.active) crop.end();
    else onClose();
  });
  useEffect(
    () =>
      pushEscapeLayer(() => {
        close();
      }),
    [],
  );

  // Capture keys before the page behind the dialog can handle them.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (canZoom && zoomForKey(e.key, { zoomBy, reset })) {
        e.preventDefault();
        return;
      }
      if (!failed && canCopy && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void copy();
        return;
      }
      wrapTabFocus(e, dialogRef.current);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [canCopy, canZoom, copy, failed, reset, zoomBy]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <motion.div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Image: ${label}`}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={IMAGE_VIEWER_TRANSITION}
      className="fixed inset-0 z-dialog bg-bg/60 focus:outline-none"
      onClick={crop.active ? undefined : onClose}
    >
      <div
        ref={stageRef}
        className="absolute inset-0 flex items-center justify-center overflow-hidden px-8 pb-24 pt-16"
      >
        {failed ? (
          <div
            className="flex max-w-full flex-col items-center gap-3 rounded-lg bg-raised px-6 py-5 text-muted shadow-lg"
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <Picture className="size-control-md shrink-0" />
            <span className="max-w-full truncate text-label text-secondary">{label}</span>
            <span className="text-body text-balance">Image is no longer available</span>
          </div>
        ) : (
          <div
            key={src}
            ref={contentRef}
            {...(crop.active ? {} : zoom.contentHandlers)}
            className={`relative touch-none ${zoom.contentCursor}`}
            style={zoom.contentStyle}
            onClick={(e) => {
              e.stopPropagation();
            }}
            onDoubleClick={(e) => {
              if (!crop.active) zoom.toggleAt(e.clientX, e.clientY);
            }}
          >
            <motion.img
              ref={imageRef}
              src={src}
              alt={label}
              draggable={false}
              {...imageViewerContentMotion(reduceMotion)}
              {...(stepped ? { initial: false } : {})}
              className={
                vector
                  ? // eslint-disable-next-line design-policy/design-tokens -- lightbox fit: the window minus the stage's padding (pt-16 pb-24, px-8)
                    'block h-[calc(100vh-10rem)] w-[calc(100vw-4rem)] select-none rounded-lg bg-bg object-contain p-10 shadow-lg'
                  : // eslint-disable-next-line design-policy/design-tokens -- lightbox fit: the window minus the stage's padding (pt-16 pb-24, px-8)
                    'block max-h-[calc(100vh-10rem)] max-w-[calc(100vw-4rem)] select-none rounded-md object-contain shadow-lg'
              }
              onError={() => {
                setFailed(true);
              }}
            />
            {crop.active && <CropOverlay rect={crop.rect} onChange={crop.setRect} />}
          </div>
        )}
      </div>
      <ViewerCloseButton onClose={onClose} />
      {(!failed || pages) && (
        <ViewerToolbar label="Image controls">
          {crop.active && <CropControls crop={crop} />}
          {!crop.active && pages && <ViewerPager {...pages} />}
          {canZoom && pages && <ViewerToolbarDivider />}
          {canZoom && (
            <>
              <ViewerToolbarButton
                label="Zoom out (−)"
                disabled={!zoom.canZoomOut}
                onClick={() => {
                  zoomBy(1 / ZOOM_STEP);
                }}
              >
                <Minus className="size-icon-md" />
              </ViewerToolbarButton>
              <ViewerToolbarButton
                label={`Zoom ${zoomPercent}%, fit to window (0)`}
                onClick={reset}
              >
                <span className="min-w-12 text-center tabular-nums">{zoomPercent}%</span>
              </ViewerToolbarButton>
              <ViewerToolbarButton
                label="Zoom in (+)"
                disabled={!zoom.canZoomIn}
                onClick={() => {
                  zoomBy(ZOOM_STEP);
                }}
              >
                <Plus className="size-icon-md" />
              </ViewerToolbarButton>
              <ViewerToolbarDivider />
              {onCrop && (
                <ViewerToolbarButton
                  label="Crop"
                  onClick={() => {
                    reset();
                    crop.start();
                  }}
                >
                  <Crop className="size-icon-md" />
                  <span className="pr-1">Crop</span>
                </ViewerToolbarButton>
              )}
              {canCopy && (
                <ViewerToolbarButton
                  label={copied ? 'Copied' : 'Copy image'}
                  onClick={() => void copy()}
                >
                  {copied ? (
                    <CircleCheckFilled className="size-icon-md" />
                  ) : (
                    <Copy className="size-icon-md" />
                  )}
                </ViewerToolbarButton>
              )}
              <ViewerToolbarButton
                label="Download"
                onClick={() => {
                  void downloadImage(src, label);
                }}
              >
                <Download className="size-icon-md" />
              </ViewerToolbarButton>
              {onOpenBeside && (
                <>
                  <ViewerToolbarDivider />
                  <ViewerToolbarButton
                    label="Open in side panel"
                    onClick={() => {
                      if (imageRef.current) onOpenBeside(imageRef.current);
                    }}
                  >
                    <PanelRight className="size-icon-md" />
                    <span className="pr-1">Side panel</span>
                  </ViewerToolbarButton>
                </>
              )}
            </>
          )}
        </ViewerToolbar>
      )}
    </motion.div>
  );
}
