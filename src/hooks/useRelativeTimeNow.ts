import { useEffect, useState } from 'react';
import { useDocumentVisible } from './useDocumentVisible';

const REFRESH_MS = 30_000;

/** The time relative labels count from, refreshed often enough to stay honest
    without re-rendering a whole list every second. Pauses while the window is
    hidden, and with `until`, stops once that time has passed. */
export function useRelativeTimeNow(until?: number): number {
  const visible = useDocumentVisible();
  const [now, setNow] = useState(() => Date.now());
  const running = visible && (until === undefined || now < until);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [running]);
  return now;
}
