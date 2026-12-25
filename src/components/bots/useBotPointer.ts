import { useEffect, type RefObject } from 'react';
import { isDocumentVisible } from '../../hooks/useDocumentVisible';
import { prefersReducedMotion } from '../../lib/motion';

// Bots' eyes follow the pointer while it is near them. One listener serves
// every avatar on screen: once a frame it reads all their rects, then writes
// each one's eye offset as CSS variables, so following never re-renders React
// and never interleaves layout reads with style writes.

/** How far, in grid units, the face may turn toward the pointer. */
const MAX_X = 2.6;
const MAX_Y = 2.2;
/** Pointers closer than this many pixels from an avatar's centre are followed. */
const MIN_REACH = 160;
const REACH_PER_SIZE = 4;
/** With the pointer still this long, eyes drift back to their own gaze. */
const SETTLE_MS = 2500;

const avatars = new Set<HTMLElement>();
let pointer: { x: number; y: number } | null = null;
let frame = 0;
let settleTimer = 0;

function setLook(avatar: HTMLElement, x: number, y: number) {
  avatar.style.setProperty('--bot-look-x', x.toFixed(2));
  avatar.style.setProperty('--bot-look-y', y.toFixed(2));
}

function settle() {
  pointer = null;
  avatars.forEach((avatar) => {
    setLook(avatar, 0, 0);
  });
}

function follow() {
  frame = 0;
  const at = pointer;
  if (!at) return;
  const looks = [...avatars].map((avatar) => {
    const rect = avatar.getBoundingClientRect();
    const reach = Math.max(MIN_REACH, rect.width * REACH_PER_SIZE);
    const dx = at.x - (rect.left + rect.width / 2);
    const dy = at.y - (rect.top + rect.height / 2);
    if (rect.width === 0 || Math.hypot(dx, dy) > reach) return { avatar, x: 0, y: 0 };
    const half = reach / 2;
    return {
      avatar,
      x: Math.max(-1, Math.min(1, dx / half)) * MAX_X,
      y: Math.max(-1, Math.min(1, dy / half)) * MAX_Y,
    };
  });
  for (const { avatar, x, y } of looks) setLook(avatar, x, y);
}

function onPointerMove(event: PointerEvent) {
  if (prefersReducedMotion() || !isDocumentVisible()) return;
  pointer = { x: event.clientX, y: event.clientY };
  if (!frame) frame = requestAnimationFrame(follow);
  window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(settle, SETTLE_MS);
}

function start() {
  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', settle);
  window.addEventListener('blur', settle);
}

function stop() {
  document.removeEventListener('pointermove', onPointerMove);
  document.documentElement.removeEventListener('pointerleave', settle);
  window.removeEventListener('blur', settle);
  cancelAnimationFrame(frame);
  window.clearTimeout(settleTimer);
  frame = 0;
  pointer = null;
}

/** Lets this avatar's eyes follow the pointer while `enabled`. */
export function useBotPointer(avatar: RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const element = avatar.current;
    if (!enabled || !element) return;
    avatars.add(element);
    if (avatars.size === 1) start();
    return () => {
      avatars.delete(element);
      setLook(element, 0, 0);
      if (avatars.size === 0) stop();
    };
  }, [avatar, enabled]);
}
