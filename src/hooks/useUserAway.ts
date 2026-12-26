import { useEffect, useState } from 'react';
import { isRemoteClient, systemIdleTime } from '../lib/desktop';

const AWAY_AFTER_SECONDS = 10 * 60;
const RETURN_CHECK_MS = 1_000;

/** Whether nobody has touched this computer, in any app, for ten minutes. */
export function useUserAway(): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    // A remote reader is there however long the laptop itself has been left.
    if (isRemoteClient()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      const idleSeconds = await systemIdleTime();
      if (disposed || idleSeconds === null) return;
      const secondsLeft = AWAY_AFTER_SECONDS - idleSeconds;
      setAway(secondsLeft <= 0);
      timer = setTimeout(
        () => void look(),
        secondsLeft > 0 ? secondsLeft * 1_000 : RETURN_CHECK_MS,
      );
    };
    void look();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);
  return away;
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
