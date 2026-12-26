import { useEffect, useSyncExternalStore } from 'react';
import { isRemoteClient, systemIdleTime } from '../lib/desktop';

const AWAY_AFTER_SECONDS = 10 * 60;
const RETURN_CHECK_MS = 1_000;

const listeners = new Set<() => void>();
let away = false;
let timer: ReturnType<typeof setTimeout> | undefined;

async function look(): Promise<void> {
  const idleSeconds = await systemIdleTime();
  if (listeners.size === 0 || idleSeconds === null) return;
  const secondsLeft = AWAY_AFTER_SECONDS - idleSeconds;
  if (away !== secondsLeft <= 0) {
    away = !away;
    for (const listener of listeners) listener();
  }
  clearTimeout(timer);
  timer = setTimeout(() => void look(), away ? RETURN_CHECK_MS : secondsLeft * 1_000);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // A remote reader is there however long the laptop itself has been left.
  if (listeners.size === 1 && !isRemoteClient()) void look();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    away = false;
  };
}

/** Whether nobody has touched this computer, in any app, for ten minutes. The app watches it while it runs. */
export function isUserAway(): boolean {
  return away;
}

export function useUserAway(): boolean {
  return useSyncExternalStore(subscribe, isUserAway, isUserAway);
}

/**
 * Holds endless animations while nobody is there: a working chat's shimmer
 * alone redraws the window sixty times a second. Animations that end still play,
 * so nothing that arrives meanwhile is left half shown.
 */
export function useLoopsRestWhileAway(): void {
  const away = useUserAway();
  useEffect(() => {
    if (!away) return;
    // The rate, unlike pause(), leaves each animation's play state to the stylesheet.
    const setLoopRate = (rate: number) => {
      for (const animation of document.getAnimations()) {
        const timing = animation.effect?.getComputedTiming();
        // A loop held before its delay is over drops out of getAnimations() for good.
        // It is held once it begins.
        const hasBegun = timing?.progress !== null;
        if (hasBegun && timing?.iterations === Infinity) animation.playbackRate = rate;
      }
    };
    const rest = () => {
      setLoopRate(0);
    };
    rest();
    document.addEventListener('animationstart', rest);
    return () => {
      document.removeEventListener('animationstart', rest);
      setLoopRate(1);
    };
  }, [away]);
}
