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
import { readScreen } from './elements.mjs';
import { SHIFT_KEYS, keysFor, keysToRemoveBefore } from './keyboard.mjs';

// iOS misses a tap that is over sooner.
const SHORTEST_TOUCH_MS = 40;
const CHECK_AGAIN_MS = 2000;
const RETURN = 0x28;

const ORIENTATIONS = {
  portrait: Orientation.portrait,
  portrait_upside_down: Orientation.portraitUpsideDown,
  landscape_left: Orientation.landscapeLeft,
  landscape_right: Orientation.landscapeRight,
};

// How long a paste can take to show, and to be over once it does.
const PASTE_SHOWS_MS = 1000;
const PASTE_POLL_MS = 20;
const PASTE_ENDS_MS = 150;
// Past this many characters, stepping back over a paste takes longer than its space is worth.
const MOST_STEPS = 200;

/** Touch, keys and buttons for one device, sent in the order they came. */
export function createInput({ udid, hid, capture, screen, onShadowed }) {
  let lastSent = Promise.resolve();
  // Text still waiting for its turn to be pasted, which what is typed next joins.
  let waitingPaste;
  // What was typed on the current line, as far as it is known.
  let line = '';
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

  async function type(text) {
    const keys = keysFor(text);
    const isDelivered = keys ? await pressKeys(keys) : await paste(text);
    line = (line + text).split('\n').at(-1);
    return isDelivered;
  }

  async function pressKeys(keys) {
    const delivered = await Promise.all(keys.map(({ type, usage }) => hid.key(type, usage)));
    return delivered.every(Boolean);
  }

  async function paste(text) {
    // When the first key a device gets is a paste, iOS asks whether the app may have the text.
    if (!(await pressKeys(SHIFT_KEYS))) return false;
    const staged = await stagePasteboardText(udid, text);
    if (!staged.ok) return false;
    const changes = capture.contentChangeCount();
    if (!(await pressKeys(PASTE_KEY_EVENTS))) return false;
    await pasteToLand(changes);
    const characters = [...new Intl.Segmenter().segment(text)];
    if (characters.length > MOST_STEPS || !(await hasAddedSpace(text))) return true;
    return pressKeys(keysToRemoveBefore(characters.length, line + text));
  }

  // iOS can put a space between a word and what is pasted after it. Only one that
  // is seen is taken out: a field may have refused the text, and would lose its own.
  async function hasAddedSpace(text) {
    const word = line.match(/\S+$/)?.[0];
    if (!word || /^\s/.test(text)) return false;
    // iOS may have made the first letter a capital.
    const spaced = `${word} ${text}`.toLowerCase();
    const { elements } = await readScreen(udid).catch(() => ({ elements: [] }));
    return elements.some(({ value }) => value?.toLowerCase().includes(spaced));
  }

  // An app pastes in its own time, and keys pressed before that would come first.
  async function pasteToLand(changes) {
    const deadline = performance.now() + PASTE_SHOWS_MS;
    while (capture.contentChangeCount() === changes && performance.now() < deadline)
      await delay(PASTE_POLL_MS);
    await delay(PASTE_ENDS_MS);
  }

  function rotate(direction) {
    const cycle = direction === 'left' ? ROTATE_LEFT_CYCLE : ROTATE_RIGHT_CYCLE;
    held = cycle[held ?? screen.orientation()];
    return hid.orientation(ORIENTATIONS[held]);
  }

  function deliver(event) {
    if (event.type === 'touch' || event.usage === RETURN) line = '';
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

  async function sendInTurn(event) {
    // These two take another way in, which Device Hub leaves open.
    const isAlwaysOpen = event.type === 'rotate' || event.name === 'home';
    const check = isAlwaysOpen ? undefined : checkShadow();
    const sent = lastSent.then(async () => {
      if (event === waitingPaste) waitingPaste = undefined;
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
  }

  return {
    /** Rejects when it did not reach the device. */
    send(event) {
      if (event.type === 'text' && waitingPaste) {
        waitingPaste.text += event.text;
        return waitingPaste.sent;
      }
      waitingPaste = undefined;
      const sent = sendInTurn(event);
      if (event.type === 'text' && !keysFor(event.text))
        waitingPaste = Object.assign(event, { sent });
      return sent;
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
