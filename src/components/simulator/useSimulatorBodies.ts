import { useEffect, useState } from 'react';
import type { SimulatorBody } from '@droidex/protocol';
import { simulatorApi } from '../../lib/simulator';

/** What the device looks like, one for each screen it has. Null until that is known. */
export function useSimulatorBodies(udid: string): SimulatorBody[] | null {
  const [bodies, setBodies] = useState<SimulatorBody[] | null>(null);
  useEffect(() => {
    let isCurrent = true;
    void simulatorApi()
      ?.bodies(udid)
      .catch((error: unknown) => {
        // The screen is as useful without its device around it.
        console.error('The simulator’s frame could not be read from Xcode.', error);
        return [];
      })
      .then((found) => {
        if (isCurrent) setBodies(found);
      });
    return () => {
      isCurrent = false;
    };
  }, [udid]);
  return bodies;
}
