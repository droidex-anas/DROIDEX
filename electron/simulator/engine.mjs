// Runs one simulator's picture, touch and screen reading, in a process of its
// own so that a crash in Apple's private frameworks cannot take DROIDEX down.
// This folder is the only code that knows serve-sim. Nothing here opens a port:
// pictures go to the pane over a MessagePort and the rest to the main process.
import { simulatorDeviceInfo } from 'serve-sim/src/device.ts';
import { deviceSupportsHomeIndicatorFlick } from 'serve-sim/src/devicekit-chrome.ts';
import {
  NativeCapture,
  NativeHid,
  SPOTLIGHT_BUNDLE_ID,
  SPRINGBOARD_BUNDLE_ID,
  axFrontmostAsync,
} from 'serve-sim/src/native.ts';
import { createElementReader, queryAccessibility } from './elements.mjs';
import { createInput } from './input.mjs';
import { takePicture } from './picture.mjs';
import { createScreen } from './screen.mjs';
import { streamScreen } from './stream.mjs';

// A device can fail to send a first picture without a word.
const START_MS = 20_000;

const { parentPort } = process;
const [udid, firstRef] = process.argv.slice(2);
// Tells another DROIDEX that the simulator is in use.
process.title = `DROIDEX Simulator ${udid}`;
const tell = (event, detail) => parentPort.postMessage({ event, ...detail });

const capture = new NativeCapture(udid);
const screen = createScreen({
  udid,
  capture,
  onChange: (size) => tell('screen', { screen: size }),
});
let hasHomeIndicator = false;
const hid = new NativeHid(udid, {
  getOrientation: screen.orientation,
  supportsHomeIndicator: () => hasHomeIndicator,
  isInputShadowed: () => input.isShadowed(),
});
const input = createInput({
  udid,
  hid,
  capture,
  screen,
  onShadowed: (isShadowed) => tell('input', { input: isShadowed ? 'device-hub' : 'ok' }),
});
const readElements = createElementReader({ udid, capture, firstRef: Number(firstRef) });

const methods = {
  stream: (_, port) => streamScreen(capture, port),
  input: input.send,
  restoreInput: input.restore,
  async elements(options) {
    await screen.look();
    return readElements(options);
  },
  async appInFront() {
    const { bundleId } = JSON.parse(await queryAccessibility(() => axFrontmostAsync(udid)));
    const isHome = bundleId === SPRINGBOARD_BUNDLE_ID || bundleId === SPOTLIGHT_BUNDLE_ID;
    return isHome ? undefined : bundleId;
  },
  async screenshot() {
    await screen.look();
    return takePicture(capture, screen.turn());
  },
};

parentPort.on('message', async ({ data: { id, method, argument }, ports: [port] }) => {
  if (method === 'stop') {
    await input.close().catch(() => {});
    await capture.stop();
    process.exit(0);
  }
  try {
    tell('answer', { id, result: await methods[method](argument, port) });
  } catch (error) {
    tell('answer', { id, error: { message: error.message, code: error.code } });
  }
});

const givingUp = setTimeout(() => process.exit(1), START_MS);
await capture.start();
await Promise.all([screen.start(await hid.isFoldable()), input.checkShadow()]);
clearTimeout(givingUp);
tell('ready');
void screen.follow();
simulatorDeviceInfo(udid).then(
  (device) => {
    hasHomeIndicator = device !== null && deviceSupportsHomeIndicatorFlick(device);
  },
  // Home then only leaves the app in front, and does not go on to the first page.
  () => {},
);
