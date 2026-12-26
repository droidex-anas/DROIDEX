import { useEffect, useState, type ReactNode } from 'react';
import { CirclePause, CirclePlay } from '@droidex/icons';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { prefersReducedMotion } from '../../lib/motion';
import { Button } from './Button';

interface FilmProps<Beat extends string> {
  /** Each beat with how long it holds, in milliseconds. After the last it starts over. */
  beats: readonly (readonly [beat: Beat, holds: number])[];
  /** The beat that says the most on its own, shown instead under reduced motion. */
  still: Beat;
  children: (beat: Beat) => ReactNode;
}

/**
 * A short film drawn live from the app's own parts, for an `Announcement`. It
 * only says which beat it is; the parts move themselves from one to the next.
 */
export function Film<Beat extends string>({ beats, still, children }: FilmProps<Beat>) {
  const [isStill] = useState(prefersReducedMotion);
  const [at, setAt] = useState(() => (isStill ? beats.findIndex(([beat]) => beat === still) : 0));
  const [isPaused, setIsPaused] = useState(false);
  const visible = useDocumentVisible();
  const [beat, holds] = beats[at];

  useEffect(() => {
    if (isStill || isPaused || !visible) return;
    const timer = setTimeout(() => {
      setAt((at + 1) % beats.length);
    }, holds);
    return () => {
      clearTimeout(timer);
    };
  }, [at, beats.length, holds, isPaused, isStill, visible]);

  return (
    <>
      <div inert aria-hidden="true" className="absolute inset-0">
        {children(beat)}
      </div>
      {!isStill && (
        <div className="absolute bottom-3 right-3">
          <Button
            size="sm"
            icon={isPaused ? CirclePlay : CirclePause}
            aria-label={isPaused ? 'Play' : 'Pause'}
            onClick={() => {
              setIsPaused(!isPaused);
            }}
          />
        </div>
      )}
    </>
  );
}
