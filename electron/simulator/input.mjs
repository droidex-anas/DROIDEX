import { setTimeout as delay } from 'node:timers/promises';
import {
  ROTATE_LEFT_CYCLE,
  ROTATE_RIGHT_CYCLE,
  homeIndicatorEdge,
} from 'serve-sim/src/client/simulator/orientation.ts';
import {
  readDeviceHubInputShadowed,
  repairDeviceHubInput,
} from 'serve-sim/src/device-hub-input.ts';
import { Orientation } from 'serve-sim/src/native.ts';
import { PASTE_KEY_EVENTS, stagePasteboardText } from 'serve-sim/src/pasteboard.ts';
import { displayTouchToRaw } from 'serve-sim/src/touch-remap.ts';

// iOS misses a tap that is over sooner.
const SHORTEST_TOUCH_MS = 40;
const CHECK_AGAIN_MS = 2000;

const ORIENTATIONS = {
  portrait: Orientation.portrait,
  portrait_upside_down: Orientation.portraitUpsideDown,
  landscape_left: Orientation.landscapeLeft,
  landscape_right: Orientation.landscapeRight,
};

// The characters of a US keyboard by USB usage, which starts at 4. A space
// stands for a key that types nothing here.
const FIRST_USAGE = 4;
const SHIFT = 0xe1;
const SPACE = 0x2c;
const PLAIN_KEYS = "abcdefghijklmnopqrstuvwxyz1234567890\n    -=[]\\ ;'`,./";
const SHIFTED_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()     _+{}| :"~<>?';

/** Touch, keys and buttons for one device, sent in the order they came. */
export function createInput({ udid, hid, screen, onShadowed }) {
  let lastSent = Promise.resolve();
  let finger;
  let held;
  let isShadowed = false;
  let checkedAt = -Infinity;
  let checking;

  // Device Hub can take touch and keys away at any time, and what is sent then
  // is lost without a word.
  function checkShadow() {
    if (!checking && performance.now() - checkedAt < CHECK_AGAIN_MS) return undefined;
    checking ??= readDeviceHubInputShadowed(udid).then((found) => {
      checking = undefined;
      checkedAt = performance.now();
      if (found === null || found === isShadowed) return;
      isShadowed = found;
      onShadowed(isShadowed);
    });
    return checking;
  }

  function refuseShadowed() {
    if (!isShadowed) return;
    throw Object.assign(new Error('Device Hub is controlling this simulator.'), {
      code: 'device-hub',
    });
  }

  async function touch({ phase, x, y }) {
    if (phase === 'begin')
      finger = {
        beganAt: performance.now(),
        edge: homeIndicatorEdge(y),
        orientation: screen.orientation(),
      };
    // The rest of a drag that began on an engine before this one.
    if (!finger) return true;
    const { beganAt, edge, orientation } = finger;
    const { width, height } = screen.pixels();
    if (phase === 'end') {
      await delay(Math.max(0, beganAt + SHORTEST_TOUCH_MS - performance.now()));
      finger = undefined;
    } else {
      finger.at = { x, y };
    }
    const raw = displayTouchToRaw({ type: phase, x, y, edge }, orientation);
    return hid.touch(phase, raw.x, raw.y, width, height, raw.edge);
  }

  // One plain character is a key press, as from a keyboard. Anything else is
  // pasted, which is slower but gives exactly the same text.
  async function type(text) {
    const events = keyEventsFor(text) ?? PASTE_KEY_EVENTS;
    if (events === PASTE_KEY_EVENTS) {
      const staged = await stagePasteboardText(udid, text);
      if (!staged.ok) return false;
    }
    const delivered = await Promise.all(events.map((event) => hid.key(event.type, event.usage)));
    return delivered.every(Boolean);
  }

  function rotate(direction) {
    const cycle = direction === 'left' ? ROTATE_LEFT_CYCLE : ROTATE_RIGHT_CYCLE;
    held = cycle[held ?? screen.orientation()];
    return hid.orientation(ORIENTATIONS[held]);
  }

  function deliver(event) {
    switch (event.type) {
      case 'touch':
        return touch(event);
      case 'key':
        return hid.key(event.phase, event.usage);
      case 'text':
        return type(event.text);
      case 'button':
        return hid.button(event.name);
      case 'rotate':
        return rotate(event.direction);
    }
  }

  return {
    /** Rejects when it did not reach the device. */
    async send(event) {
      // These two take another way in, which Device Hub leaves open.
      const isAlwaysOpen = event.type === 'rotate' || event.name === 'home';
      const check = isAlwaysOpen ? undefined : checkShadow();
      const sent = lastSent.then(async () => {
        if (isAlwaysOpen) return deliver(event);
        if (isShadowed) await check;
        refuseShadowed();
        return deliver(event);
      });
      lastSent = sent.catch(() => {});
      const isDelivered = await sent;
      if (!isAlwaysOpen) {
        await check;
        refuseShadowed();
      }
      if (!isDelivered) throw new Error('The simulator did not take the input.');
      if (event.type === 'rotate') await screen.lookForTurn();
    },
    isShadowed: () => isShadowed,
    checkShadow,
    /** Restarts the device's touch service, which closes its open apps. */
    async restore() {
      await repairDeviceHubInput(udid);
      checkedAt = -Infinity;
      await checkShadow();
      refuseShadowed();
    },
    /** Lifts a finger that would otherwise stay on the glass. */
    async close() {
      if (finger) await touch({ phase: 'end', ...finger.at });
      await hid.close();
    },
  };
}

function keyEventsFor(text) {
  const isShifted = SHIFTED_KEYS.includes(text);
  const index = (isShifted ? SHIFTED_KEYS : PLAIN_KEYS).indexOf(text);
  if (text.length !== 1 || (index < 0 && text !== ' ')) return undefined;
  const usage = text === ' ' ? SPACE : FIRST_USAGE + index;
  const press = [
    { type: 'down', usage },
    { type: 'up', usage },
  ];
  if (!isShifted || text === ' ') return press;
  return [{ type: 'down', usage: SHIFT }, ...press, { type: 'up', usage: SHIFT }];
}
