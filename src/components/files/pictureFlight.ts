import { animate } from 'framer-motion';
import { prefersReducedMotion } from '../../lib/motion';

// A picture on its way from the full view to its tab beside the chat, so you
// see where it went.

/** Slow to leave, so the panel has opened by the time the picture gets there. */
const FLIGHT = { duration: 0.45, ease: [0.45, 0, 0.1, 1] } as const;
/** With no tab to land in by then, it goes. */
const WAIT_MS = 1500;

interface Flight {
  opening: number;
  copy: HTMLCanvasElement;
  from: DOMRect;
}

let waiting: Flight | null = null;

function dropWaiting(): void {
  waiting?.copy.remove();
  waiting = null;
}

/** Leaves a copy of the picture where it stands, for `landPicture` to bring over. */
export function liftPicture(picture: HTMLImageElement, opening: number): void {
  dropWaiting();
  if (prefersReducedMotion()) return;
  const from = picture.getBoundingClientRect();
  // Drawn from the one on screen: a second image would be blank until it loaded.
  const copy = document.createElement('canvas');
  copy.width = Math.min(from.width * devicePixelRatio, picture.naturalWidth);
  copy.height = (copy.width * from.height) / from.width;
  copy.getContext('2d')?.drawImage(picture, 0, 0, copy.width, copy.height);
  copy.className = 'pointer-events-none fixed z-dialog max-w-none rounded-md shadow-lg';
  for (const side of ['left', 'top', 'width', 'height'] as const)
    copy.style[side] = `${String(from[side])}px`;
  document.body.append(copy);
  const flight = { opening, copy, from };
  waiting = flight;
  setTimeout(() => {
    if (waiting === flight) dropWaiting();
  }, WAIT_MS);
}

/** Brings the copy to the picture that takes its place, which shows once it is there. */
export async function landPicture(picture: HTMLImageElement, opening: number): Promise<void> {
  if (waiting?.opening !== opening) return;
  const { copy, from } = waiting;
  waiting = null;
  picture.style.visibility = 'hidden';
  try {
    // It has no size until it loads. One that cannot be read says so itself.
    await picture.decode().catch(() => undefined);
    await animate(0, 1, {
      ...FLIGHT,
      onUpdate: (along) => {
        if (!picture.isConnected) copy.remove();
        // Read each frame: the panel is still opening around it.
        else copy.style.transform = onTheWay(from, picture.getBoundingClientRect(), along);
      },
    });
  } finally {
    copy.remove();
    picture.style.visibility = '';
  }
}

function onTheWay(from: DOMRect, to: DOMRect, along: number): string {
  const right = to.left + to.width / 2 - (from.left + from.width / 2);
  const down = to.top + to.height / 2 - (from.top + from.height / 2);
  const scale = 1 + (to.width / from.width - 1) * along;
  return `translate(${String(right * along)}px, ${String(down * along)}px) scale(${String(scale)})`;
}
