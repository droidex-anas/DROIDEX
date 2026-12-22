// How the computer_use tool reads in the transcript, whichever way the harness
// spells its server: `mcp__droidex-computer__computer_use`, or the bare name.
const COMPUTER_USE_TOOL = /^(?:(?:mcp__)?droidex[-_]computer_{2,3})?computer_use$/i;

export function isComputerUseTool(name?: string): boolean {
  return COMPUTER_USE_TOOL.test(name ?? '');
}

type Verbs = [done: string, live: string, base: string];

const STEPS: Record<string, Verbs> = {
  apps: ['Listed open apps', 'Listing open apps', 'list open apps'],
  propose: ['Suggested a level for', 'Suggesting a level for', 'suggest a level for'],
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

/** Whether a call only listed apps or suggested a level, and so worked in none. */
export function isInNoApp(args: unknown): boolean {
  if (!args || typeof args !== 'object' || !('action' in args)) return false;
  return args.action === 'apps' || args.action === 'propose';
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
