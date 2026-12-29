import { BOT_HARNESSES } from '@droidex/protocol';
import { useEffect, useState } from 'react';
import { prefersReducedMotion } from '../../../lib/motion';
import { sideOf } from './crewSpots';

const ARRIVE_MS = 260;

/** The team comes on one after another the first time you get to it. */
export function useGathering(on: boolean): {
  /** How many have arrived. */
  arrived: number;
  /** Everyone is here and the bot has seen them all. */
  gathered: boolean;
  /** Who the bot leans over to, as WelcomeFace takes it. */
  lean: number;
} {
  const everyone = BOT_HARNESSES.length;
  // Counts one past the last, so the bot has time to look at that one too.
  const [arrived, setArrived] = useState(() => (prefersReducedMotion() ? everyone + 1 : 0));
  useEffect(() => {
    if (!on || arrived > everyone) return;
    const timer = setTimeout(
      () => {
        setArrived(arrived + 1);
      },
      arrived === everyone ? ARRIVE_MS * 2 : ARRIVE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [on, arrived, everyone]);
  const looking = on && arrived > 0 && arrived <= everyone;
  return { arrived, gathered: arrived > everyone, lean: looking ? sideOf(arrived - 1) : 0 };
}
