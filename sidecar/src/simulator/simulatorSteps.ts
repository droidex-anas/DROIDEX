import type {
  SimulatorElement,
  SimulatorInput,
  SimulatorRequest,
  SimulatorTarget,
} from '@droidex/protocol';
import { targetName } from './simulatorText.js';

/** What `press` presses: the device's buttons, and keys by their USB usage. */
const BUTTONS = ['home', 'lock'] as const;
const KEYS = {
  return: 40,
  escape: 41,
  delete: 42,
  tab: 43,
  space: 44,
  right: 79,
  left: 80,
  down: 81,
  up: 82,
};
export const PRESSABLE = [...BUTTONS, ...(Object.keys(KEYS) as (keyof typeof KEYS)[])] as const;

export interface SimulatorCall {
  action: SimulatorAction;
  udid?: string | undefined;
  ref?: string | undefined;
  x?: number | undefined;
  y?: number | undefined;
  to_ref?: string | undefined;
  to_x?: number | undefined;
  to_y?: number | undefined;
  seconds?: number | undefined;
  text?: string | undefined;
  key?: (typeof PRESSABLE)[number] | undefined;
  appearance?: 'light' | 'dark' | undefined;
  size?: string | undefined;
  direction?: 'left' | 'right' | undefined;
  width?: number | undefined;
  height?: number | undefined;
  url?: string | undefined;
  then_read?: boolean | undefined;
}

/** One call: what main is asked, and the same step as the card and the answer word it. */
interface Step {
  request: SimulatorRequest;
  /** Such as `Tap "Save"`. */
  asks: string;
  /** Such as `Tapped "Save".`, which the chat's row reads too. None when the answer says it. */
  done?: string;
}

type Named = (target: SimulatorTarget) => string;

const STEPS = {
  devices: () => ({ request: { action: 'devices' }, asks: 'List the simulators' }),
  attach: ({ udid }) => ({
    request: { action: 'attach', ...(udid ? { udid } : {}) },
    asks: 'Attach a simulator to this chat',
  }),
  detach: () => ({
    request: { action: 'detach' },
    asks: 'Detach the simulator from this chat',
    done: 'Detached the simulator.',
  }),
  boot: ({ udid }) => ({
    request: { action: 'boot', udid: required(udid, 'udid') },
    asks: 'Start a simulator',
    done: 'Started the simulator.',
  }),
  shutdown: ({ udid }) => ({
    request: { action: 'shutdown', udid: required(udid, 'udid') },
    asks: 'Shut down the simulator',
    done: 'Shut down the simulator.',
  }),
  read: () => ({ request: { action: 'read' }, asks: 'Read the screen' }),
  screenshot: () => ({ request: { action: 'screenshot' }, asks: 'Take a screenshot' }),
  tap: ({ ref, x, y, seconds, then_read: thenRead = false }, named) => {
    const from = target({ ref, x, y });
    return {
      request: { action: 'touch', from, ...(seconds ? { seconds } : {}), thenRead },
      asks: `Tap ${named(from)}`,
      done: `Tapped ${named(from)}.`,
    };
  },
  swipe: (call, named) => {
    const from = target(call);
    const to = target({ ref: call.to_ref, x: call.to_x, y: call.to_y }, 'to_');
    const { seconds, then_read: thenRead = false } = call;
    return {
      request: { action: 'touch', from, to, ...(seconds ? { seconds } : {}), thenRead },
      asks: `Swipe from ${named(from)} to ${named(to)}`,
      done: `Swiped from ${named(from)} to ${named(to)}.`,
    };
  },
  type: ({ text, then_read: thenRead = false }) => {
    const typed = required(text, 'text');
    return {
      request: { action: 'input', steps: [{ type: 'text', text: typed }], thenRead },
      asks: `Type in the app\n${typed}`,
      done: 'Typed it.',
    };
  },
  press: ({ key, then_read: thenRead = false }) => {
    const pressed = required(key, 'key');
    return {
      request: { action: 'input', steps: pressSteps(pressed), thenRead },
      asks: `Press ${pressed}`,
      done: `Pressed ${pressed}.`,
    };
  },
  rotate: ({ direction, then_read: thenRead = false }) => {
    const turned = required(direction, 'direction');
    return {
      request: { action: 'input', steps: [{ type: 'rotate', direction: turned }], thenRead },
      asks: `Turn the simulator to the ${turned}`,
      done: `Turned it to the ${turned}.`,
    };
  },
  appearance: ({ appearance }) => {
    const look = required(appearance, 'appearance');
    return {
      request: { action: 'appearance', appearance: look },
      asks: `Switch the simulator to ${look} mode`,
      done: `Switched to ${look} mode.`,
    };
  },
  text_size: ({ size }) => {
    const chosen = required(size, 'size');
    return {
      request: { action: 'text_size', size: chosen },
      asks: `Set the simulator's text size to ${chosen}`,
      done: `Set the text size to ${chosen}.`,
    };
  },
  open_url: ({ url }) => {
    const opened = required(url, 'url');
    return {
      request: { action: 'open_url', url: opened },
      asks: `Open a link in the simulator\n${opened}`,
      done: `Opened ${opened}.`,
    };
  },
  point_out: ({ ref, x, y, width, height, text }, named) => {
    const from = target({ ref, x, y });
    const at =
      'ref' in from
        ? from
        : {
            area: {
              ...from,
              width: required(width, 'width'),
              height: required(height, 'height'),
            },
          };
    return {
      request: { action: 'point_out', at, text: required(text, 'text') },
      asks: `Point out ${named(from)}`,
      done: `Pointed out ${named(from)}.`,
    };
  },
} satisfies Record<string, (call: SimulatorCall, named: Named) => Step>;

type SimulatorAction = keyof typeof STEPS;
export const SIMULATOR_ACTIONS = Object.keys(STEPS) as [SimulatorAction, ...SimulatorAction[]];

/** What a call comes to. `elements` are the ones its refs were read from. */
export function stepOf(call: SimulatorCall, elements?: SimulatorElement[]): Step {
  return STEPS[call.action](call, (aim) => targetName(aim, elements));
}

function required<Value>(value: Value | undefined, field: string): Value {
  if (value === undefined) throw new Error(`${field}: needed for this action.`);
  return value;
}

function target(
  { ref, x, y }: Pick<SimulatorCall, 'ref' | 'x' | 'y'>,
  prefix = '',
): SimulatorTarget {
  if (ref !== undefined) return { ref };
  if (x === undefined || y === undefined)
    throw new Error(`${prefix}ref: needed for this action, or ${prefix}x and ${prefix}y.`);
  return { x, y };
}

function pressSteps(key: (typeof PRESSABLE)[number]): SimulatorInput[] {
  if (key === 'home' || key === 'lock') return [{ type: 'button', name: key }];
  const usage = KEYS[key];
  return [
    { type: 'key', phase: 'down', usage },
    { type: 'key', phase: 'up', usage },
  ];
}
