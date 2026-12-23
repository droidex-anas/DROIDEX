import { useEffect, useEffectEvent, useRef } from 'react';
import { setStandingToast, type StandingToast } from '../lib/toast';

/** Keeps a toast up for as long as `notice` is there; `waitMs` holds back one that may pass. */
export function useStandingToast(notice: StandingToast | null, waitMs = 0): void {
  const idRef = useRef<number | null>(null);
  const show = useEffectEvent(() => {
    idRef.current = setStandingToast(idRef.current, notice);
  });
  useEffect(() => {
    if (waitMs === 0) {
      show();
      return undefined;
    }
    const timer = setTimeout(show, waitMs);
    return () => {
      clearTimeout(timer);
    };
  }, [notice?.message, notice?.variant, waitMs]);
  useEffect(
    () => () => {
      idRef.current = setStandingToast(idRef.current, null);
    },
    [],
  );
}
