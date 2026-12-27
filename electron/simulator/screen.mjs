import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  isLandscapeOrientation,
  rotationDegreesForOrientation,
} from 'serve-sim/src/client/simulator/orientation.ts';
import { DUO_COVER_SIZE } from 'serve-sim/src/device-pose.ts';
import { parseIntegratedScreenOrientations } from 'serve-sim/src/duo-state.ts';

const execute = promisify(execFile);
const LOOK_MS = 500;
const TURN_MS = 1500;

/**
 * The size of the screen and which way up the app on it is. The device draws
 * every picture as if it were held upright, so the pane has to turn it.
 */
export function createScreen({ udid, capture, onChange }) {
  let pixels;
  let scale;
  let orientation;
  let looking;

  async function simctl(...args) {
    return (await execute('/usr/bin/xcrun', ['simctl', ...args])).stdout;
  }

  function report() {
    if (!pixels || !scale || !orientation) return;
    const isSideways = isLandscapeOrientation(orientation);
    const width = pixels.width / scale;
    const height = pixels.height / scale;
    onChange({
      width: isSideways ? height : width,
      height: isSideways ? width : height,
      turn: turn(),
    });
  }

  const turn = () => (rotationDegreesForOrientation(orientation) + 360) % 360;

  async function readOrientation() {
    const found = parseIntegratedScreenOrientations(await simctl('io', udid, 'enumerate')).cover;
    if (!found || found === orientation) return;
    orientation = found;
    report();
  }

  // One question at a time: the answer to a second would be the same.
  function look() {
    looking ??= readOrientation().finally(() => {
      looking = undefined;
    });
    return looking;
  }

  // A device says it has started a little before anything on it has a way up.
  async function lookUntilKnown() {
    while (!orientation) {
      await look();
      if (!orientation) await delay(LOOK_MS);
    }
  }

  return {
    /** Resolves once the first picture is there and it is known how to show it. */
    async start(isFoldable) {
      // Folded is the only way DROIDEX shows a folding iPhone.
      if (isFoldable)
        await capture.setPreferredScreenSize(DUO_COVER_SIZE.width, DUO_COVER_SIZE.height);
      const [declaredScale] = await Promise.all([
        simctl('getenv', udid, 'SIMULATOR_MAINSCREEN_SCALE'),
        lookUntilKnown(),
        new Promise((resolve, reject) => {
          capture
            .subscribeSize((size) => {
              pixels = size;
              report();
              resolve();
            })
            .catch(reject);
        }),
      ]);
      scale = Number(declaredScale);
      report();
    },
    pixels: () => pixels,
    orientation: () => orientation,
    /** How many degrees clockwise a picture has to be turned to be upright. */
    turn,
    look,
    /** Waits for the app to follow a turn of the device. Some never do. */
    async lookForTurn() {
      const before = orientation;
      const deadline = performance.now() + TURN_MS;
      while (orientation === before && performance.now() < deadline) await look();
    },
    /** An app can turn by itself, so this looks whenever the screen has changed and come to rest. */
    async follow() {
      let changes = capture.contentChangeCount();
      let changesSeen = changes;
      for (;;) {
        await delay(LOOK_MS);
        const now = capture.contentChangeCount();
        const isResting = now === changes;
        changes = now;
        if (!isResting || now === changesSeen) continue;
        changesSeen = now;
        // A look that fails is made up for after the next change.
        await look().catch(() => {});
      }
    },
  };
}
