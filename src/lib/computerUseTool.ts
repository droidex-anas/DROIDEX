import { isRecord, type TranscriptEvent } from '@droidex/protocol';
import { splitToolName } from './toolNames';

// How the computer_use tool reads in the transcript. Some harnesses drop its server.
export function isComputerUseTool(name?: string): boolean {
  const { server, tool } = splitToolName(name ?? '');
  return tool === 'computer_use' && (!server || server === 'droidex-computer');
}

type Verbs = [done: string, live: string, base: string];

const STEPS: Record<string, Verbs> = {
  apps: ['Listed open apps', 'Listing open apps', 'list open apps'],
  request_access: ['Asked for access to', 'Asking for access to', 'ask for access to'],
  read: ['Read', 'Reading', 'read'],
  screenshot: ['Took a screenshot of', 'Taking a screenshot of', 'take a screenshot of'],
  launch: ['Opened', 'Opening', 'open'],
  click: ['Clicked in', 'Clicking in', 'click in'],
  select: ['Chose an option in', 'Choosing an option in', 'choose an option in'],
  scroll: ['Scrolled in', 'Scrolling in', 'scroll in'],
  right_click: ['Right-clicked in', 'Right-clicking in', 'right-click in'],
  set_value: ['Typed in', 'Typing in', 'type in'],
  type: ['Typed in', 'Typing in', 'type in'],
  press: ['Pressed a key in', 'Pressing a key in', 'press a key in'],
};

/** Whether a call only listed apps or asked for access, and so worked in none. */
export function isInNoApp(args: unknown): boolean {
  if (!args || typeof args !== 'object' || !('action' in args)) return false;
  return args.action === 'apps' || args.action === 'request_access';
}

// Names the app and the kind of step only: typed text may be something the
// user would not want repeated.
export function describeComputerUse(
  args: Record<string, unknown>,
): { verbs: Verbs; app: string } | null {
  const { action, app } = args;
  if (typeof action !== 'string' || !Object.hasOwn(STEPS, action)) return null;
  return { verbs: STEPS[action], app: typeof app === 'string' ? app : '' };
}

/** The app a computer use call worked in, or undefined for any other call. */
export function computerUseApp({ toolName, toolArgs }: TranscriptEvent): string | undefined {
  if (!isComputerUseTool(toolName) || !isRecord(toolArgs) || isInNoApp(toolArgs)) return undefined;
  return describeComputerUse(toolArgs)?.app;
}
