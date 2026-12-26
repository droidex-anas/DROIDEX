import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CircleCheckFilled, Copy, Download } from '@droidex/icons';
import { claimOpeningFocus } from '../../lib/openedFiles';
import { useCopyImage } from '../media/copyImage';
import { downloadImage } from '../media/downloadImage';
import { useImageZoom, zoomForKey } from '../media/useImageZoom';
import { usePreloadedNeighbours, type ViewerPages } from '../media/viewerChrome';
import { FloatingBar } from '../ui/FloatingBar';
import { landPicture } from './pictureFlight';
import { PreviewProblem } from './PreviewStatus';
import { StageAction, StagePager, StageZoom } from './stageControls';
import './imageStage.css';

/**
 * A picture in a pane: fitted to it, with zoom, pan, copy and save on the bar
 * below. Given several `pages`, it steps through them.
 */
export function ImageStage({
  src,
  label,
  vector = false,
  pages,
  opening,
  onDownload = () => downloadImage(src, label),
}: {
  src: string;
  label: string;
  /** A drawing has no pixel size, so it grows to fill the pane. */
  vector?: boolean;
  pages?: ViewerPages;
  /** The opening it was put on screen by, which hands it the keys. */
  opening?: number;
  onDownload?: () => Promise<void>;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;
  const zoom = useImageZoom({
    stageRef,
    contentRef: imageRef,
    imageRef,
    src,
    vector,
    enabled: !failed,
  });
  const canCopy = !/^blob:/i.test(src);
  const { copied, copy } = useCopyImage(src);
  const several = pages !== undefined && pages.srcs.length > 1;

  usePreloadedNeighbours(pages);

  // Before paint, so a picture moved here from the full view is never seen twice.
  useLayoutEffect(() => {
    if (opening !== undefined && imageRef.current) void landPicture(imageRef.current, opening);
  }, [opening]);

  // Arrows to step, + and − to zoom.
  useEffect(() => {
    if (opening !== undefined && claimOpeningFocus(opening))
      stageRef.current?.focus({ preventScroll: true });
  }, [opening]);

  const onKeyDown = (event: KeyboardEvent) => {
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === 'c' && canCopy && !failed) void copy();
    else if (command || event.altKey) return;
    else if (several && event.key === 'ArrowLeft') pages.onShow(Math.max(0, pages.index - 1));
    else if (several && event.key === 'ArrowRight')
      pages.onShow(Math.min(pages.srcs.length - 1, pages.index + 1));
    else if (failed || !zoomForKey(event.key, zoom)) return;
    event.preventDefault();
  };

  return (
    <div className="relative h-full" onKeyDown={onKeyDown}>
      <div
        ref={stageRef}
        tabIndex={-1}
        className="absolute inset-0 flex items-center justify-center overflow-hidden px-6 pb-16 pt-4 focus:outline-none"
      >
        {failed ? (
          <PreviewProblem
            title="Couldn't open this image"
            detail="It may have been moved or deleted."
          />
        ) : (
          // The checkerboard shows only through a picture's own transparency.
          <img
            key={src}
            ref={imageRef}
            src={src}
            alt={label}
            draggable={false}
            {...zoom.contentHandlers}
            className={`image-checkerboard block max-h-full max-w-full touch-none select-none rounded-md object-contain shadow-sm ${
              vector ? 'size-full' : ''
            } ${zoom.contentCursor}`}
            style={zoom.contentStyle}
            onDoubleClick={(event) => {
              zoom.toggleAt(event.clientX, event.clientY);
            }}
            onError={() => {
              setFailedSrc(src);
            }}
          />
        )}
      </div>
      {(!failed || several) && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
          <div className="pointer-events-auto">
            <FloatingBar label="Image controls">
              {several && (
                <StagePager
                  noun="image"
                  index={pages.index}
                  count={pages.srcs.length}
                  onShow={pages.onShow}
                />
              )}
              {several && !failed && <FloatingBar.Divider />}
              {!failed && (
                <>
                  <StageZoom {...zoom} />
                  <FloatingBar.Divider />
                  {canCopy && (
                    <StageAction
                      label={copied ? 'Copied' : 'Copy image'}
                      icon={copied ? CircleCheckFilled : Copy}
                      onClick={() => void copy()}
                    />
                  )}
                  <StageAction
                    label="Save image"
                    icon={Download}
                    onClick={() => void onDownload()}
                  />
                </>
              )}
            </FloatingBar>
          </div>
        </div>
      )}
    </div>
  );
}
