import type { TranscriptEvent } from '@droidex/protocol';
import { callInFlight } from './callInFlight';
import { describeLink } from './linkPresentation';
import { splitToolName } from './toolNames';

// How DROIDEX's own browser tools read in the transcript: what the agent did on
// the page, in plain words, and the page that work left the browser on.

/** The browser tool a call named, whichever way the harness spells the server. */
export function browserToolOf(name?: string): string | null {
  const { server, tool } = splitToolName(name ?? '');
  return server === 'droidex-browser' && tool.startsWith('browser_') ? tool : null;
}

export interface BrowserStep {
  // "Opened", "Read the page": what the row says once the call is done.
  verb: string;
  // The same step while the call is in flight: "Opening", "Reading the page".
  liveVerb: string;
  // The same step when it failed: "Didn't open".
  failedVerb: string;
  object: string;
}

type Verbs = [done: string, live: string, base: string];

const STEPS: Record<string, Verbs> = {
  browser_read_page: ['Read the page', 'Reading the page', 'read the page'],
  browser_read_text: ['Read the page text', 'Reading the page text', 'read the page text'],
  browser_screenshot: ['Took a screenshot', 'Taking a screenshot', 'take a screenshot'],
  browser_click: ['Clicked', 'Clicking', 'click'],
  browser_drag: ['Dragged', 'Dragging', 'drag'],
  browser_hover: ['Hovered', 'Hovering', 'hover'],
  browser_fill: ['Filled in a field', 'Filling in a field', 'fill in a field'],
  browser_fill_login: [
    'Filled in the saved login',
    'Filling in the saved login',
    'fill in the saved login',
  ],
  browser_type: ['Typed', 'Typing', 'type'],
  browser_scroll: ['Scrolled', 'Scrolling', 'scroll'],
  browser_wait: ['Waited', 'Waiting', 'finish waiting'],
  browser_batch: [
    'Ran steps on the page',
    'Running steps on the page',
    'finish the steps on the page',
  ],
  browser_inspect: ['Inspected an element', 'Inspecting an element', 'inspect an element'],
  browser_network: ['Read network activity', 'Reading network activity', 'read network activity'],
  browser_console: ['Read the console', 'Reading the console', 'read the console'],
  browser_evaluate: ['Ran a script', 'Running a script', 'run a script'],
};

const HISTORY: Record<string, Verbs> = {
  back: ['Went back', 'Going back', 'go back'],
  forward: ['Went forward', 'Going forward', 'go forward'],
  reload: ['Reloaded the page', 'Reloading the page', 'reload the page'],
};

// Only what the call itself says: a ref means nothing to a reader, and typed
// text may be something the user would not want repeated.
export function describeBrowserCall(tool: string, args: unknown): BrowserStep | null {
  const record = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const text = (key: string) => (typeof record[key] === 'string' ? record[key] : '');
  const step = ([verb, liveVerb, base]: Verbs, object = ''): BrowserStep => ({
    verb,
    liveVerb,
    failedVerb: `Didn't ${base}`,
    object,
  });
  if (tool === 'browser_open') {
    return Object.hasOwn(HISTORY, text('action'))
      ? step(HISTORY[text('action')])
      : step(['Opened', 'Opening', 'open'], text('url'));
  }
  if (tool === 'browser_viewport') {
    // A call that names neither does nothing, and is not described as a change.
    if (!text('size') && !text('scheme')) return null;
    if (!text('size'))
      return step([
        'Changed the color scheme',
        'Changing the color scheme',
        'change the color scheme',
      ]);
    return text('scheme')
      ? step([
          'Changed the page size and color scheme',
          'Changing the page size and color scheme',
          'change the page size and color scheme',
        ])
      : step(['Changed the page size', 'Changing the page size', 'change the page size']);
  }
  if (tool === 'browser_find') return step(['Looked for', 'Looking for', 'find'], text('query'));
  if (tool === 'browser_press') return step(['Pressed', 'Pressing', 'press'], text('key'));
  return Object.hasOwn(STEPS, tool) ? step(STEPS[tool]) : null;
}

export interface BrowserPage {
  title?: string;
  url: string;
  /** The address is an open's argument, not yet confirmed or redacted by its result. */
  pending?: boolean;
}

/** Whether the address is whole: one the tools redacted is not a link to hand out. */
export function isWholeUrl(url: string): boolean {
  // A page off the web shows only its scheme, which is no address at all.
  return !url.includes('%5Bredacted%5D') && !url.endsWith(':[hidden]');
}

// A browser tool's answer ends with the page it left the browser on, on a line
// of its own: "[Title · url]". A screenshot's answer adds where it was saved.
const PAGE_LINE = /(?:^|\n)\[(.*) · (\S+)\](?:\nSaved at [^\n]*)?\s*$/;
// These hand back what the page itself wrote and name no page, so nothing in
// their answers is taken for one.
const PAGE_WORDS = new Set(['browser_console', 'browser_network', 'browser_inspect']);

/**
 * The page a turn's browser work is on: the one its latest answer names, or
 * the address it is opening when that open has not answered yet. `events` are
 * the turn's browser calls and their results, in order.
 */
export function browserPageOf(events: TranscriptEvent[]): BrowserPage | null {
  const callById = new Map(
    events
      .filter((event) => event.kind === 'tool_call' && event.toolUseId)
      .map((event) => [event.toolUseId, event]),
  );
  const answered = new Set<string | undefined>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.kind === 'tool_result') {
      answered.add(event.toolUseId);
      // A result with no id answers the call right before it.
      const call = event.toolUseId ? callById.get(event.toolUseId) : events[i - 1];
      const tool = call?.kind === 'tool_call' ? browserToolOf(call.toolName) : null;
      const line = PAGE_WORDS.has(tool ?? '') ? null : PAGE_LINE.exec(event.text ?? '');
      if (line) return { title: line[1] === 'Untitled' ? undefined : line[1], url: line[2] };
    } else if (browserToolOf(event.toolName) === 'browser_open' && !answered.has(event.toolUseId)) {
      // An open that failed or was refused never becomes the page.
      const url = describeBrowserCall('browser_open', event.toolArgs)?.object;
      if (url) return { url, pending: true };
    }
  }
  return null;
}

/**
 * What the agent is doing on the page right now: its latest call that has no
 * answer yet, or null when none is in flight.
 */
export function browserStepInFlight(events: TranscriptEvent[]): BrowserStep | null {
  const call = callInFlight(events);
  const tool = browserToolOf(call?.toolName);
  return tool ? describeBrowserCall(tool, call?.toolArgs) : null;
}

// The step in flight in words, as the Browser card and the full-screen line
// say it ("Clicking Sign in"); an address being opened reads as its site,
// while a search reads as it was typed.
export function browserStepLabel(events: TranscriptEvent[]): string | null {
  const step = browserStepInFlight(events);
  if (!step) return null;
  const object =
    step.liveVerb === 'Opening' ? (describeLink(step.object)?.host ?? step.object) : step.object;
  return `${step.liveVerb} ${object}`.trim();
}
