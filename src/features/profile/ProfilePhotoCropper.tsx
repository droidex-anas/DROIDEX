import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { MAX_PROFILE_PHOTO_CHARS } from '../../../packages/remote/src';
import { Button } from '../../components/ui/Button';
import { DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import type { PickedPhoto } from './profilePhoto';

// The crop circle on screen, and the saved square, in pixels.
const STAGE = 256;
const OUTPUT = 256;
const MAX_ZOOM = 4;
const NUDGE = 8;
const ZOOM_STEP = 1.1;
const QUALITIES = [0.8, 0.65, 0.5];

interface View {
  zoom: number;
  /** Where the image centre sits, from the stage centre. */
  x: number;
  y: number;
}

function coverScale(image: HTMLImageElement): number {
  return STAGE / Math.min(image.naturalWidth, image.naturalHeight);
}

function clamp(value: number, limit: number): number {
  return Math.min(limit, Math.max(-limit, value));
}

/** Keeps the circle covered: no zooming out past the image, no dragging off its edge. */
function settle(image: HTMLImageElement, view: View): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, view.zoom));
  const scale = coverScale(image) * zoom;
  return {
    zoom,
    x: clamp(view.x, (image.naturalWidth * scale - STAGE) / 2),
    y: clamp(view.y, (image.naturalHeight * scale - STAGE) / 2),
  };
}

/** Zooms about the stage centre, so what is in the middle stays there. */
function zoomTo(image: HTMLImageElement, view: View, zoom: number): View {
  const next = Math.min(MAX_ZOOM, Math.max(1, zoom));
  const ratio = next / view.zoom;
  return settle(image, { zoom: next, x: view.x * ratio, y: view.y * ratio });
}

function encodePhoto(image: HTMLImageElement, view: View): string {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT;
  canvas.height = OUTPUT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot prepare a photo.');
  const scale = coverScale(image) * view.zoom;
  const side = STAGE / scale;
  // A transparent PNG would turn black as a JPEG.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, OUTPUT, OUTPUT);
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image,
    image.naturalWidth / 2 - (STAGE / 2 + view.x) / scale,
    image.naturalHeight / 2 - (STAGE / 2 + view.y) / scale,
    side,
    side,
    0,
    0,
    OUTPUT,
    OUTPUT,
  );
  for (const type of ['image/webp', 'image/jpeg']) {
    for (const quality of QUALITIES) {
      const photo = canvas.toDataURL(type, quality);
      // A browser without a WebP encoder answers with a PNG, far too large to keep.
      if (!photo.startsWith(`data:${type};`)) break;
      if (photo.length <= MAX_PROFILE_PHOTO_CHARS) return photo;
    }
  }
  throw new Error('This picture could not be saved. Choose another one.');
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Drag, pinch, scroll or use the keys to fit a picture in the circle. */
export function ProfilePhotoCropper({
  photo,
  onBack,
  onDone,
}: {
  photo: PickedPhoto;
  onBack: () => void;
  onDone: (photo: string) => void;
}) {
  const { image, url } = photo;
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [error, setError] = useState('');
  const stageRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const hintId = useId();

  // The cropper takes the dialog's place, so focus would otherwise drop to the page.
  useEffect(() => {
    stageRef.current?.focus();
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    // React's wheel listener is passive, and the dialog must not scroll instead.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      setView((current) => zoomTo(image, current, current.zoom * Math.exp(-event.deltaY / 400)));
    };
    stage.addEventListener('wheel', wheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', wheel);
    };
  }, [image]);

  const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };
  const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = pointers.current;
    const last = held.get(event.pointerId);
    if (!last) return;
    const next = { x: event.clientX, y: event.clientY };
    const other = [...held].find(([id]) => id !== event.pointerId)?.[1];
    held.set(event.pointerId, next);
    if (other) {
      const before = distance(last, other);
      if (before > 0) {
        const ratio = distance(next, other) / before;
        setView((current) => zoomTo(image, current, current.zoom * ratio));
      }
      return;
    }
    setView((current) =>
      settle(image, { ...current, x: current.x + next.x - last.x, y: current.y + next.y - last.y }),
    );
  };
  const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
  };

  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? NUDGE * 4 : NUDGE;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key] as [number, number] | undefined;
    if (move) {
      setView((current) =>
        settle(image, { ...current, x: current.x + move[0], y: current.y + move[1] }),
      );
    } else if (event.key === '+' || event.key === '=') {
      setView((current) => zoomTo(image, current, current.zoom * ZOOM_STEP));
    } else if (event.key === '-') {
      setView((current) => zoomTo(image, current, current.zoom / ZOOM_STEP));
    } else {
      return;
    }
    event.preventDefault();
  };

  const choose = () => {
    try {
      onDone(encodePhoto(image, view));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This picture could not be saved.');
    }
  };

  const scale = coverScale(image) * view.zoom;
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  return (
    <>
      <DialogTitle>Position your photo</DialogTitle>
      <DialogBody>
        <div className="flex flex-col items-center gap-4 pt-2">
          <div
            ref={stageRef}
            tabIndex={0}
            role="group"
            aria-label="Photo position"
            aria-describedby={hintId}
            className="relative size-64 shrink-0 cursor-grab touch-none select-none overflow-hidden rounded-lg active:cursor-grabbing"
            onPointerDown={pointerDown}
            onPointerMove={pointerMove}
            onPointerUp={pointerUp}
            onPointerCancel={pointerUp}
            onKeyDown={keyDown}
          >
            <img
              src={url}
              alt=""
              draggable={false}
              className="pointer-events-none absolute left-1/2 top-1/2 max-w-none"
              style={{
                width,
                height,
                transform: `translate(${String(view.x - width / 2)}px, ${String(view.y - height / 2)}px)`,
              }}
            />
            {/* Dims what falls outside the circle. */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-full"
              style={{ boxShadow: `0 0 0 ${String(STAGE)}px var(--scrim)` }}
            />
          </div>
          <p id={hintId} className="text-balance text-center text-caption text-muted">
            Drag to move it, and scroll or pinch to zoom.
            <span className="sr-only"> Arrow keys move it, and + and − zoom.</span>
          </p>
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={view.zoom}
            aria-label="Zoom"
            onChange={(event) => {
              const zoom = Number(event.target.value);
              setView((current) => zoomTo(image, current, zoom));
            }}
            className="h-1 w-52 cursor-pointer rounded-full phone:w-full"
            style={{ accentColor: 'var(--accent)' }}
          />
          {error !== '' && (
            <p role="alert" className="text-body text-danger">
              {error}
            </p>
          )}
        </div>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button variant="primary" onClick={choose}>
          Use photo
        </Button>
      </DialogActions>
    </>
  );
}
