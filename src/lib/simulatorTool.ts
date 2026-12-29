import { splitToolName } from './toolNames';

// How the simulator tools read in the transcript. Some harnesses drop their server.
export function isSimulatorTool(name?: string): boolean {
  const { server, tool } = splitToolName(name ?? '');
  return /^simulator(_run)?$/.test(tool) && (!server || server === 'droidex-simulator');
}

type Verbs = [done: string, live: string, base: string];

const STEPS: Record<string, Verbs> = {
  devices: ['Listed', 'Listing', 'list'],
  attach: ['Chose', 'Choosing', 'choose'],
  detach: ['Disconnected', 'Disconnecting', 'disconnect'],
  boot: ['Started', 'Starting', 'start'],
  shutdown: ['Shut down', 'Shutting down', 'shut down'],
  read: ['Read', 'Reading', 'read'],
  screenshot: ['Took a screenshot', 'Taking a screenshot', 'take a screenshot'],
  tap: ['Tapped', 'Tapping', 'tap'],
  swipe: ['Swiped', 'Swiping', 'swipe'],
  type: ['Typed in', 'Typing in', 'type in'],
  press: ['Pressed', 'Pressing', 'press'],
  rotate: ['Turned', 'Turning', 'turn'],
  appearance: ['Switched to', 'Switching to', 'switch to'],
  text_size: ['Set', 'Setting', 'set'],
  open_url: ['Opened', 'Opening', 'open'],
  point_out: ['Pointed out', 'Pointing out', 'point out'],
};
const BUILD: Verbs = ['Built and opened', 'Building', 'build'];
/** A long build answers before it is done, and the agent asks again. */
const STILL_BUILDING: Verbs = ['Building', 'Building', 'build'];
const CHOOSE_APP: Verbs = ['Found several apps to build in', 'Building', 'build'];

/** What a step was done to: words of ours, then whatever the app or the agent named. */
interface Target {
  thing: string;
  object?: string;
}

export interface SimulatorStep extends Target {
  verbs: Verbs;
  /** The user said no, or has not answered yet, so it was not done. */
  isRefused: boolean;
}

const REFUSED =
  /^(?:The user (?:did not allow|allowed) this|This was taken back|Still waiting for)/;

/** Whether a call only looked after the devices, and so worked in no app. */
export function isInNoSimulatorApp(args: unknown): boolean {
  if (!args || typeof args !== 'object' || !('action' in args)) return false;
  return ['devices', 'detach', 'boot', 'shutdown'].includes(String(args.action));
}

/** The app a call's answer says was on screen, or none at the Home Screen. */
export function simulatorAppIn(answer: string): string | undefined {
  return (
    /^(?:Built (.+) and opened it|Opened (.+))\.\n/.exec(answer)?.slice(1).find(Boolean) ??
    /, showing (?!the Home Screen\.)(.+?)\. The screen is /.exec(answer)?.[1]
  );
}

/** What a simulator call did, once its answer has come. Typed text is left out: it may be private. */
export function describeSimulatorCall(
  name: string | undefined,
  args: Record<string, unknown>,
  answer = '',
): SimulatorStep | null {
  const isRefused = REFUSED.test(answer);
  if (splitToolName(name ?? '').tool === 'simulator_run') {
    const verbs = runVerbs(args, answer);
    const app = verbs === CHOOSE_APP ? 'this project' : appToRun(args, answer);
    return { verbs, thing: app, isRefused };
  }
  const { action } = args;
  if (typeof action !== 'string' || !Object.hasOwn(STEPS, action)) return null;
  return { verbs: STEPS[action], ...targetOf(action, args, answer), isRefused };
}

function runVerbs(args: Record<string, unknown>, answer: string): Verbs {
  if (answer.startsWith('Still building')) return STILL_BUILDING;
  if (answer.startsWith('This project has several apps')) return CHOOSE_APP;
  return args.app_path ? STEPS.open_url : BUILD;
}

function appToRun({ scheme, app_path: path }: Record<string, unknown>, answer: string): string {
  const named = simulatorAppIn(answer) ?? /^Still building (.+) after \d/.exec(answer)?.[1];
  if (named) return named;
  if (typeof path === 'string') return path.replace(/^.*\/|\.app$/g, '');
  return typeof scheme === 'string' ? scheme : 'the app';
}

function targetOf(action: string, args: Record<string, unknown>, answer: string): Target {
  const given = (key: string) => {
    const value = args[key];
    return typeof value === 'string' ? value : '';
  };
  switch (action) {
    case 'devices':
      return { thing: 'simulators' };
    case 'attach': {
      const device = /^Attached (.+) \[/.exec(answer)?.[1];
      return device ? { thing: '', object: device } : { thing: 'a simulator' };
    }
    case 'read':
      return { thing: simulatorAppIn(answer) ?? 'the screen' };
    case 'screenshot': {
      const app = simulatorAppIn(answer);
      return { thing: app ? `of ${app}` : '' };
    }
    case 'tap':
    case 'point_out': {
      // The call has a ref that means nothing to the user; the answer has the name, as JSON.
      const label = /^(?:Tapped|Pointed out) ("(?:[^"\\]|\\.)*")/.exec(answer)?.[1];
      if (label) return { thing: '', object: String(JSON.parse(label)) };
      return { thing: action === 'tap' ? 'the screen' : 'part of the screen' };
    }
    case 'swipe':
      return { thing: 'the screen' };
    case 'type':
      return { thing: 'the app' };
    case 'press':
      return { thing: '', object: given('key') };
    case 'rotate':
      return { thing: `the simulator ${given('direction')}`.trimEnd() };
    case 'appearance':
      return { thing: `${given('appearance') || 'another'} mode` };
    case 'text_size':
      return { thing: 'the text size to', object: given('size') };
    case 'open_url':
      return { thing: '', object: given('url') };
    default:
      return { thing: 'the simulator' };
  }
}
