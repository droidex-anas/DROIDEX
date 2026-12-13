import { PROVIDER_KINDS, type TranscriptEvent } from '@droidex/protocol';
import { browserToolOf, describeBrowserCall } from './browserTools';
import { isChildSessionTool } from './childSessionEvents';
import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import { pathFileName } from './pathDisplay';
export { childSessionInfo, isChildSessionTool } from './childSessionEvents';

export type ToolCat =
  | 'read'
  | 'create'
  | 'edit'
  | 'exec'
  | 'search'
  | 'web'
  | 'skill'
  | 'task'
  | 'other';

export const CAT_LABEL: Record<ToolCat, string> = {
  read: 'Read',
  create: 'Create',
  edit: 'Edit',
  exec: 'Execute',
  search: 'Search',
  web: 'Fetch',
  skill: 'Skill',
  task: 'Child session',
  other: 'Tool',
};

// The words that name a read. `open` reads a file for a first-party tool but
// names a browser action for an MCP server, so it is not a head word there.
const READ_WORDS = new Set(['read', 'cat', 'view', 'open', 'list', 'ls']);
const READ_HEADS = new Set(['read', 'cat', 'view', 'list', 'ls']);

function toolCategory(
  name: string | undefined,
  args: unknown,
  { file, pattern, query }: { file?: string; pattern?: string; query?: string },
): ToolCat {
  if (droidexTool(name)) return 'other';
  const { server, tool } = splitToolName(name ?? '');
  const n = tool.toLowerCase();
  if (/create|write|new/.test(n)) return 'create';
  if (/edit|patch|replace|modify|update|insert/.test(n)) return 'edit';
  if (/exec|run|bash|shell|command|terminal/.test(n)) return 'exec';
  // A search verb is claimed only when the call carries something to search
  // with. A bare `query` is what tools of every kind take (searching skills,
  // docs, the tool list itself), so a name containing "search" proves nothing:
  // without a pattern, or a query aimed at a path, the tool keeps its own name.
  if (/grep|search|glob|find/.test(n) && (pattern ?? (query && file))) return 'search';
  if (/fetch|web|url|http/.test(n)) return 'web';
  // Only a real spawn is a child session. The Task *family* (TaskOutput,
  // TaskStop) merely inspects or ends an existing subagent, so it must not
  // borrow the "Child session" label and read like a new spawn.
  if (isChildSessionTool(name, args)) return 'task';
  if (n.includes('skill')) return 'skill';
  // An MCP server's tool is a read when its name leads with one (`read_file`,
  // `list_directory`), so `browser_open` keeps its own name. A first-party tool
  // may put the verb last (`NotebookRead`), so any word counts there — but it
  // must be a whole word: "ToolSearch" merely contains the letters of "ls".
  const tokens = toolNameTokens(tool);
  const reads = server
    ? READ_HEADS.has(tokens[0] ?? '')
    : tokens.some((token) => READ_WORDS.has(token));
  return reads ? 'read' : 'other';
}

export function toolMeta(name?: string, args?: unknown): { cat: ToolCat; detail: string } {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const s = (k: string) => (typeof a[k] === 'string' ? a[k] : undefined);
  const file = s('file_path') ?? s('path') ?? s('filename') ?? s('target_file');
  const cmd = s('command') ?? s('cmd') ?? s('script');
  const pattern = s('pattern') ?? s('glob');
  const query = s('query');
  const childSession = s('subagent_type') ?? s('subagentType') ?? s('description');
  return {
    cat: toolCategory(name, args, { file, pattern, query }),
    detail: file ?? cmd ?? pattern ?? query ?? s('url') ?? childSession ?? s('skill') ?? '',
  };
}

export interface ToolCallLabel {
  // "Read", "Ran", "Searched" — or the tool's own name, made readable, when
  // it fits no category.
  verb: string;
  // The same action while the call is still in flight: "Reading", "Running".
  liveVerb: string;
  object: string;
  objectKind: 'path' | 'command' | 'text' | 'none';
  // The MCP server a tool came from, so "Navigate · claude browser" says
  // where the capability lives without leaking the raw identifier.
  source?: string;
}

const CAT_VERBS: Record<Exclude<ToolCat, 'other'>, [done: string, live: string]> = {
  read: ['Read', 'Reading'],
  create: ['Created', 'Creating'],
  edit: ['Edited', 'Editing'],
  exec: ['Ran', 'Running'],
  search: ['Searched', 'Searching'],
  web: ['Fetched', 'Fetching'],
  skill: ['Skill', 'Skill'],
  task: ['Child session', 'Child session'],
};

// `mcp__claude_browser__navigate` → "Navigate"; `preview_start` → "Preview
// start"; `TodoWrite` → "Todo write".
export function humanizeToolName(tool: string): string {
  const words = tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function toolObjectKind(
  detail: string,
  args: Record<string, unknown>,
): ToolCallLabel['objectKind'] {
  const has = (keys: string[]) => keys.some((key) => typeof args[key] === 'string');
  if (!detail) return 'none';
  if (has(['file_path', 'path', 'filename', 'target_file'])) return 'path';
  if (has(['command', 'cmd', 'script'])) return 'command';
  return 'text';
}

// Past this many, a row of loaded tools says how many instead of naming each.
const NAMED_LOADED_TOOLS = 3;

// A tool search that names its tools (`select:server___tool_a,server___tool_b`)
// loads those definitions rather than searching, so it reads as the tools it
// loaded, by their readable names, with the server as the source when they
// all share one.
function loadedTools(args: Record<string, unknown>): ToolCallLabel | null {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const match = /^select:(.+)$/i.exec(query);
  if (!match) return null;
  const tools = match[1]
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(splitToolName);
  if (tools.length === 0) return null;
  const servers = new Set(tools.map((tool) => tool.server));
  const [server] = servers;
  return {
    verb: 'Loaded',
    liveVerb: 'Loading',
    object:
      tools.length > NAMED_LOADED_TOOLS
        ? `${String(tools.length)} tools`
        : tools.map((tool) => humanizeToolName(tool.tool)).join(', '),
    objectKind: 'text',
    source: servers.size === 1 && server ? server.replace(/[_-]+/g, ' ') : undefined,
  };
}

const SCRIPT_INPUT_OPENER = /^\/\/\s*@input:\s*\S+\s*<<\s*['"]?([^'"\s]+)['"]?\s*$/;

// Droid's code-mode runner (`Script`) and its background observer (`WaitForScript`).
// Matched only as unnamespaced first-party tools so an MCP server's own script
// tool keeps its server mark and name.
export function isScriptTool(name?: string): boolean {
  const { server, tool } = splitToolName((name ?? '').trim());
  return !server && tool.toLowerCase() === 'script';
}

export function isWaitForScriptTool(name?: string): boolean {
  const { server, tool } = splitToolName((name ?? '').trim());
  return !server && tool.toLowerCase() === 'waitforscript';
}

// One-line label for a Script call: the first step comment (`// Read configs`)
// outside directive/input headers, or the first code line if none was written.
function scriptSummary(script: string): string {
  let heredocTag: string | null = null;
  let firstCodeLine = '';
  for (const rawLine of script.split(/\r?\n/)) {
    if (heredocTag !== null) {
      if (rawLine === heredocTag) heredocTag = null;
      continue;
    }
    const line = rawLine.trim();
    if (!line) continue;
    const inputMatch = SCRIPT_INPUT_OPENER.exec(line);
    if (inputMatch) {
      heredocTag = inputMatch[1];
      continue;
    }
    if (/^\/\/\s*@/.test(line)) continue;
    if (line.startsWith('//')) {
      const comment = line.slice(2).trim();
      if (comment) return comment;
      continue;
    }
    if (!firstCodeLine) firstCodeLine = line;
  }
  return firstCodeLine;
}

function describeScriptCall(
  name: string | undefined,
  args: Record<string, unknown>,
): ToolCallLabel | null {
  if (isScriptTool(name)) {
    const raw = typeof args.script === 'string' ? args.script : '';
    const object = scriptSummary(raw);
    return {
      verb: 'Ran script',
      liveVerb: 'Running script',
      object,
      objectKind: object ? 'text' : 'none',
    };
  }
  if (isWaitForScriptTool(name)) {
    const action = typeof args.action === 'string' ? args.action : 'wait';
    if (action === 'kill') {
      return {
        verb: 'Stopped script',
        liveVerb: 'Stopping script',
        object: '',
        objectKind: 'none',
      };
    }
    if (action === 'status') {
      return {
        verb: 'Checked script',
        liveVerb: 'Checking script',
        object: '',
        objectKind: 'none',
      };
    }
    return {
      verb: 'Waited for script',
      liveVerb: 'Waiting for script',
      object: '',
      objectKind: 'none',
    };
  }
  return null;
}

/** What a finished call came back with, for the labels that name what it acted on. */
interface ToolCallOutcome {
  output?: string;
  failed?: boolean;
}

export function describeToolCall(
  name?: string,
  args?: unknown,
  outcome: ToolCallOutcome = {},
): ToolCallLabel {
  const { cat, detail } = toolMeta(name, args);
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const droidex = droidexTool(name);
  if (droidex?.family === 'chat') return chatToolLabel(droidex.tool, a, outcome);
  if (droidex?.family === 'project') return projectToolLabel(droidex.tool, a, outcome);
  if (droidex?.family === 'library') return libraryToolLabel(droidex.tool, a, outcome);
  const loaded = loadedTools(a);
  if (loaded) return loaded;
  const scriptCall = describeScriptCall(name, a);
  if (scriptCall) return scriptCall;
  const objectKind = toolObjectKind(detail, a);
  const { server, tool } = splitToolName(name ?? '');
  // Every namespaced tool names its server, categorised or not, so a GitHub
  // server's create call can wear the octocat like its uncategorised siblings.
  const source = server ? server.replace(/[_-]+/g, ' ') : undefined;
  // The app's own browser tools say what the agent did on the page.
  const browserTool = browserToolOf(name);
  const step = browserTool ? describeBrowserCall(browserTool, a) : null;
  if (step) return { ...step, objectKind: step.object ? 'text' : 'none', source };
  if (cat === 'other') {
    // No card, no borrowed verb: the tool says its own name, and one argument
    // stands in for what it was asked to do.
    const label = humanizeToolName(tool) || 'Tool';
    const object = detail || toolArgumentSummary(a);
    return {
      verb: label,
      liveVerb: label,
      object,
      objectKind: detail ? objectKind : 'text',
      source,
    };
  }
  const said = describeLookup(name, cat, a);
  if (said) return { ...said, objectKind: 'text', source };
  const [verb, liveVerb] = CAT_VERBS[cat];
  return { verb, liveVerb, object: detail, objectKind, source };
}

// DROIDEX's own MCP servers, under whatever prefix the harness gives them
// (`droidex-sessions___`, `mcp__droidex-sessions__`, OpenCode's
// `droidex-sessions-<id>_`): the sidebar chat tools, Project tools and the Library.
const DROIDEX_TOOLS = [
  {
    family: 'chat',
    pattern:
      /droidex-sessions.*?(session_(?:start|list|read|send|stop)|check_limits|secret_(?:request|run|list)|pr_watch_(?:set|status))$/,
  },
  {
    family: 'project',
    pattern:
      /droidex-project.*?_(library_search|library_add|start_agent|route|check_limits|message_agent|answer_agent|interrupt_agent|list_agents|read_handoff|resolve_task|update_plan|remember|pr_status|pr_watch_set|pr_watch_status|set_wake|ask_user|notify_user|rescue|move_task|report|ask|read_team|write_note|request_gate|read_transcript)$/,
  },
  {
    family: 'library',
    pattern:
      /droidex-library.*?_(memory_(?:search|get|note|remember|update|retire)|artifact_(?:save|search|read))$/,
  },
] as const;
const STARTED_TITLE_CHARS = 24;

export interface DroidexTool {
  family: (typeof DROIDEX_TOOLS)[number]['family'];
  tool: string;
}

export function droidexTool(name?: string): DroidexTool | undefined {
  for (const { family, pattern } of DROIDEX_TOOLS) {
    const tool = pattern.exec(name ?? '')?.[1];
    if (tool) return { family, tool };
  }
  return undefined;
}

/** A lead's notify_user call: words for the user, shown as the lead's own. */
export function isProjectUpdateCall(event: { kind?: string; toolName?: string }): boolean {
  if (event.kind !== 'tool_call') return false;
  const droidex = droidexTool(event.toolName);
  return droidex?.family === 'project' && droidex.tool === 'notify_user';
}

function said(
  failed: boolean | undefined,
  verb: string,
  liveVerb: string,
  object: string,
  refused: string,
): ToolCallLabel {
  return {
    verb: failed ? refused : verb,
    liveVerb,
    object,
    objectKind: object ? 'text' : 'none',
  };
}

// The Project's own files go by what they hold, never by their file names.
const TEAM_FILES = new Map([
  ['team', 'the team notes'],
  ['plan', 'the plan'],
  ['brief', 'the brief'],
  ['handoff', 'the handoff'],
  ['notes', 'the notes'],
]);

const GATE_KINDS = new Map([
  ['merge-to-main', 'a merge to main'],
  ['deploy', 'a deploy'],
  ['delete', 'a deletion'],
  ['spend', 'spending'],
  ['send-outside', 'sending outside'],
  ['change-goal', 'a goal change'],
]);

/* A Project tool's row says what it did, past tense and quiet; the task it
   acted on is the object. A finished call's result names what the request
   could not know, such as a queued start or a pull request's number. */
function projectToolLabel(
  tool: string,
  args: Record<string, unknown>,
  { output, failed }: ToolCallOutcome,
): ToolCallLabel {
  const task = typeof args.task === 'string' ? args.task : '';
  const result = toolResult(output);
  switch (tool) {
    case 'library_search':
      return said(
        failed,
        'Searched the Library for',
        'Searching the Library for',
        `"${cutTitle(args.query)}"`,
        "Didn't search the Library for",
      );
    case 'library_add':
      return said(
        failed,
        'Saved',
        'Saving',
        `"${typeof args.title === 'string' ? args.title.trim() : ''}" to the Library`,
        "Didn't save",
      );
    case 'start_agent':
      return result.state === 'queued'
        ? said(
            failed,
            'Queued a worker for',
            'Starting a worker on',
            task,
            "Didn't start a worker on",
          )
        : said(
            failed,
            'Started a worker on',
            'Starting a worker on',
            task,
            "Didn't start a worker on",
          );
    case 'route':
      return said(
        failed,
        'Ranked harnesses for',
        'Ranking harnesses for',
        task,
        "Didn't rank harnesses for",
      );
    case 'check_limits':
      return said(
        failed,
        'Checked usage limits',
        'Checking usage limits',
        '',
        "Didn't check usage limits",
      );
    case 'message_agent':
      return args.sender === 'user'
        ? said(
            failed,
            'Forwarded your message to',
            'Forwarding your message to',
            task,
            "Didn't forward your message to",
          )
        : said(failed, 'Messaged', 'Messaging', `the ${task} worker`, "Didn't message");
    case 'answer_agent': {
      const asked = args.decision === undefined ? 'question' : 'permission request';
      return said(failed, 'Answered', 'Answering', `${task}'s ${asked}`, "Didn't answer");
    }
    case 'interrupt_agent':
      return args.mode === 'end'
        ? said(failed, 'Ended', 'Ending', `the ${task} worker`, "Didn't end")
        : said(failed, 'Interrupted', 'Interrupting', `the ${task} worker`, "Didn't interrupt");
    case 'list_agents':
      return said(
        failed,
        'Checked on the workers',
        'Checking on the workers',
        '',
        "Didn't check on the workers",
      );
    case 'read_handoff':
      return said(failed, 'Read', 'Reading', `${task}'s handoff`, "Didn't read");
    case 'resolve_task':
      return said(failed, 'Resolved', 'Resolving', task, "Didn't resolve");
    case 'update_plan':
      return said(failed, 'Updated the plan', 'Updating the plan', '', "Didn't update the plan");
    case 'remember':
      return said(
        failed,
        'Updated project memory',
        'Updating project memory',
        '',
        "Didn't update project memory",
      );
    case 'pr_status': {
      const pr =
        typeof result.number === 'number' ? `PR #${String(result.number)}` : `${task}'s PR`;
      return said(failed, 'Checked', 'Checking', pr, "Didn't check");
    }
    case 'set_wake':
      return said(
        failed,
        'Set a wake',
        'Setting a wake',
        wakeObject(args, result),
        "Didn't set a wake",
      );
    case 'ask_user':
      return task
        ? said(failed, 'Asked you about', 'Asking you about', task, "Didn't ask you about")
        : said(
            failed,
            'Asked you a question',
            'Asking you a question',
            '',
            "Didn't ask you a question",
          );
    case 'notify_user':
      if (args.kind === 'blocker')
        return said(
          failed,
          'Flagged a blocker on',
          'Flagging a blocker on',
          task,
          "Didn't flag a blocker on",
        );
      return args.kind === 'summary'
        ? said(failed, 'Posted the summary', 'Posting the summary', '', "Didn't post the summary")
        : said(failed, 'Posted a result', 'Posting a result', '', "Didn't post a result");
    case 'rescue':
      return said(
        failed,
        'Started a rescue for',
        'Starting a rescue for',
        task,
        "Didn't start a rescue for",
      );
    case 'move_task':
      return said(failed, 'Offered to move', 'Offering to move', task, "Didn't offer to move");
    case 'read_transcript': {
      const of = typeof result.task === 'string' ? `${result.task}'s transcript` : 'the transcript';
      return said(failed, 'Read', 'Reading', of, "Didn't read");
    }
    case 'report':
      return result.rescued === true
        ? said(
            failed,
            'Wrote a fresh handoff for',
            'Writing a fresh handoff for',
            typeof result.task === 'string' ? result.task : '',
            "Didn't write a fresh handoff for",
          )
        : reportLabel(args, result, failed);
    case 'ask':
      return said(
        failed,
        'Asked the lead a question',
        'Asking the lead a question',
        '',
        "Didn't ask the lead a question",
      );
    case 'read_team':
      return said(
        failed,
        'Read',
        'Reading',
        (typeof args.file === 'string' ? TEAM_FILES.get(args.file) : undefined) ?? 'the team files',
        "Didn't read",
      );
    case 'request_gate':
      return said(
        failed,
        'Asked you to approve',
        'Asking you to approve',
        (typeof args.kind === 'string' ? GATE_KINDS.get(args.kind) : undefined) ?? 'a step',
        "Didn't ask you to approve",
      );
    case 'pr_watch_set':
    case 'pr_watch_status':
      return prWatchLabel(tool, args, result, failed);
    default:
      return said(
        failed,
        'Added a note:',
        'Adding a note:',
        cutTitle(args.title),
        "Didn't add a note:",
      );
  }
}

// A pull request's number, given as one or read from its URL.
function pullNumber(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? /\/pull\/(\d+)/.exec(value)?.[1] : undefined;
}

function prWatchLabel(
  tool: string,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  failed: boolean | undefined,
): ToolCallLabel {
  const watch = recordOf(result.watch);
  const pr = pullNumber(watch.prNumber) ?? pullNumber(watch.prUrl) ?? pullNumber(args.pr);
  let verbs: Verbs = ['Enabled', 'Enabling', 'enable'];
  if (tool === 'pr_watch_status') verbs = ['Checked', 'Checking', 'check'];
  else if (args.enabled === false) verbs = ['Turned off', 'Turning off', 'turn off'];
  return phrase(failed, verbs, 'Auto-fix PR', pr ? `on PR #${pr}` : '');
}

function wakeObject(args: Record<string, unknown>, result: Record<string, unknown>): string {
  if (args.kind === 'pull-request') {
    const pr = pullNumber(result.url);
    if (pr) return `on PR #${pr}`;
    return typeof args.task === 'string' ? `on ${args.task}'s PR` : 'on a PR';
  }
  if (args.kind === 'limit-reset') {
    const harness = PROVIDER_KINDS.find((kind) => kind === args.harness);
    return harness ? `at ${PROVIDER_LABELS[harness]}'s reset` : 'at a reset';
  }
  if (typeof result.at === 'string') {
    const at = new Date(result.at);
    if (!Number.isNaN(at.getTime()))
      return `for ${at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  }
  if (typeof args.in_minutes === 'number') return `in ${String(args.in_minutes)} minutes`;
  return typeof args.at === 'string' ? `for ${args.at}` : '';
}

/* A worker's report names its task by the handoff it wrote, or by the message
   that starts with it while the call is in flight. */
function reportLabel(
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  failed: boolean | undefined,
): ToolCallLabel {
  const path = typeof result.handoff_path === 'string' ? result.handoff_path : '';
  const message = typeof args.message === 'string' ? args.message : undefined;
  const task = /^tasks\/(T\d+)\//.exec(path)?.[1] ?? /^(T\d+)\b/.exec(message ?? '')?.[1];
  const status = typeof args.status === 'string' ? args.status : '';
  // Done and stopped report to the lead even without a message.
  if (message === undefined && status !== 'done' && status !== 'stopped')
    return said(
      failed,
      'Updated',
      'Updating',
      task ? `${task}'s handoff` : 'the handoff',
      "Didn't update",
    );
  return said(
    failed,
    'Reported',
    'Reporting',
    [task, status].filter(Boolean).join(' '),
    "Didn't report",
  );
}

function cutTitle(value: unknown): string {
  const named = typeof value === 'string' ? value.trim() : '';
  return named.length > STARTED_TITLE_CHARS
    ? `${named.slice(0, STARTED_TITLE_CHARS - 1).trimEnd()}\u2026`
    : named;
}

/* A row says which chat a call acted on, and what came of it, by what the
   tool answered; in flight, or refused, the call has none to give, and the
   request's arguments stand in. */
function chatToolLabel(
  tool: string,
  args: Record<string, unknown>,
  { output, failed }: ToolCallOutcome,
): ToolCallLabel {
  const answer = toolAnswer(output);
  const title = answer.title ?? 'a chat';
  switch (tool) {
    case 'session_start':
      return said(
        failed,
        answer.delivery === 'waiting' ? 'Queued a chat' : 'Started a chat',
        'Starting a chat',
        startedChat(args),
        "Didn't start a chat",
      );
    case 'session_list':
      return said(failed, 'Listed chats', 'Listing chats', '', "Didn't list chats");
    case 'session_read':
      return typeof args.wait_seconds === 'number' && args.wait_seconds > 0
        ? said(failed, 'Waited on', 'Waiting on', title, "Didn't wait on")
        : said(failed, 'Read', 'Reading', title, "Didn't read");
    case 'session_send':
      return sendLabel(args, answer.delivery, title, failed);
    case 'session_stop':
      return said(failed, 'Stopped', 'Stopping', title, "Didn't stop");
    case 'secret_request':
      return said(
        failed,
        'Asked you for',
        'Asking you for',
        cutTitle(args.label) || cutTitle(args.name) || 'a secret',
        "Didn't get",
      );
    case 'secret_run': {
      const argv = Array.isArray(args.argv)
        ? args.argv.filter((arg) => typeof arg === 'string')
        : [];
      return {
        verb: failed ? "Didn't run with a secret" : 'Ran with a secret',
        liveVerb: 'Running with a secret',
        object: argv.join(' '),
        objectKind: argv.length > 0 ? 'command' : 'none',
      };
    }
    case 'secret_list':
      return phrase(failed, ['Listed', 'Listing', 'list'], 'saved secrets');
    case 'pr_watch_set':
    case 'pr_watch_status':
      return prWatchLabel(tool, args, toolResult(output), failed);
    default:
      return said(
        failed,
        'Checked usage limits',
        'Checking usage limits',
        '',
        "Didn't check usage limits",
      );
  }
}
function sendLabel(
  args: Record<string, unknown>,
  delivery: string | undefined,
  title: string,
  failed?: boolean,
): ToolCallLabel {
  const asked = Array.isArray(args.answers) && args.answers.length > 0;
  const liveVerb = asked ? 'Answering' : 'Messaging';
  if (!(delivery ? delivery.endsWith('answered') : asked))
    return {
      verb: failed ? "Didn't message" : 'Messaged',
      liveVerb,
      object: title,
      objectKind: 'text',
    };
  // 'already-answered': the question was answered before these answers landed.
  const answered = !failed && delivery !== 'already-answered';
  return {
    verb: answered ? 'Answered' : "Didn't answer",
    liveVerb,
    object: `${title}'s question`,
    objectKind: 'text',
  };
}

function startedChat(args: Record<string, unknown>): string {
  const cut = cutTitle(args.title);
  return args.report_back === true && cut ? `${cut} · reports here` : cut;
}

// Done, live, and the bare verb a refusal negates: "Didn't check".
type Verbs = [done: string, live: string, base: string];

function phrase(
  failed: boolean | undefined,
  [done, live, base]: Verbs,
  thing: string,
  object = '',
): ToolCallLabel {
  const tail = thing ? ` ${thing}` : '';
  return said(failed, done + tail, live + tail, object, `Didn't ${base}${tail}`);
}

function quoted(value: unknown): string {
  const cut = cutTitle(value);
  return cut ? `"${cut}"` : '';
}

/* The Library's memory and artifact tools, in ordinary chats. */
function libraryToolLabel(
  tool: string,
  args: Record<string, unknown>,
  { output, failed }: ToolCallOutcome,
): ToolCallLabel {
  const query = quoted(args.query);
  switch (tool) {
    case 'memory_search':
    case 'artifact_search': {
      const place = tool === 'memory_search' ? 'Library memory' : 'the Library';
      return phrase(
        failed,
        ['Searched', 'Searching', 'search'],
        query ? `${place} for` : place,
        query,
      );
    }
    case 'memory_get':
      return phrase(failed, ['Read', 'Reading', 'read'], 'a Library memory');
    case 'artifact_read':
      return phrase(
        failed,
        ['Read', 'Reading', 'read'],
        '',
        quoted(toolResult(output).title) || 'a Library artifact',
      );
    case 'memory_note':
      return phrase(failed, ['Noted', 'Noting', 'note'], '', quoted(args.text));
    case 'memory_remember':
      return phrase(failed, ['Remembered', 'Remembering', 'remember'], '', quoted(args.text));
    case 'memory_update':
      return phrase(failed, ['Corrected', 'Correcting', 'correct'], 'a Library memory');
    case 'memory_retire':
      return phrase(failed, ['Retired', 'Retiring', 'retire'], 'a Library memory');
    default:
      return phrase(
        failed,
        ['Saved', 'Saving', 'save'],
        '',
        `${quoted(args.title) || 'an artifact'} to the Library`,
      );
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function toolAnswer(output?: string): { title?: string; delivery?: string } {
  const result = toolResult(output);
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  return { title: text(result.title), delivery: text(result.delivery) };
}

function toolResult(output?: string): Record<string, unknown> {
  if (!output) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    // A refusal answers in words, not JSON.
    return {};
  }
  return parsed && typeof parsed === 'object' ? { ...parsed } : {};
}

// A page's address without its scheme, "www." or query: "openai.com/security".
function readableAddress(url: string): string {
  if (!URL.canParse(url)) return url;
  const { hostname, pathname } = new URL(url);
  return `${hostname.replace(/^www\./, '')}${pathname === '/' ? '' : pathname}`;
}

// Searches and fetches say what they look for, not just where: "Searching the
// web for daybreak access · openai.com", "Fetching openai.com/security",
// "Searching onOpenAgent in src".
function describeLookup(
  name: string | undefined,
  cat: ToolCat,
  args: Record<string, unknown>,
): Pick<ToolCallLabel, 'verb' | 'liveVerb' | 'object'> | null {
  const text = (key: string) => (typeof args[key] === 'string' ? args[key] : undefined);
  if (isWebSearchTool(name)) {
    const query = text('query');
    if (!query) return null;
    const domains = args.allowed_domains ?? args.domains;
    const site = Array.isArray(domains) && typeof domains[0] === 'string' ? domains[0] : undefined;
    return {
      verb: 'Searched the web for',
      liveVerb: 'Searching the web for',
      object: site ? `${query} · ${site}` : query,
    };
  }
  const url = text('url');
  if (cat === 'web' && url)
    return { verb: 'Fetched', liveVerb: 'Fetching', object: readableAddress(url) };
  const pattern = text('pattern') ?? text('query');
  if (cat !== 'search' || !pattern) return null;
  const where = text('path');
  // A search inside one file keeps that file as its clickable target.
  if (where && /\.[a-z\d]+$/i.test(pathFileName(where))) return null;
  const [verb, liveVerb] = CAT_VERBS.search;
  return { verb, liveVerb, object: where ? `${pattern} in ${where}` : pattern };
}

/* ── Routine activity: read-only lookups that only say the agent looked.
   Several in a row fold into one line that counts them by kind. ── */

function times(count: number): string {
  if (count === 1) return '';
  return count === 2 ? ' twice' : ` ${String(count)} times`;
}

function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

const ROUTINE_PHRASES: Record<string, (count: number) => string> = {
  list_agents: (n) => `Checked on the workers${times(n)}`,
  read_handoff: (n) => `Read ${counted(n, 'handoff', 'handoffs')}`,
  read_team: (n) => `Read ${counted(n, 'team file', 'team files')}`,
  read_transcript: (n) => `Read the transcript${times(n)}`,
  check_limits: (n) => `Checked usage limits${times(n)}`,
  route: (n) => `Ranked harnesses for ${counted(n, 'task', 'tasks')}`,
  pr_status: (n) => `Checked ${counted(n, 'pull request', 'pull requests')}`,
  pr_watch_status: (n) => `Checked Auto-fix PR${times(n)}`,
  library_search: (n) => `Searched the Library${times(n)}`,
  artifact_read: (n) => `Read ${counted(n, 'Library entry', 'Library entries')}`,
  session_list: (n) => `Listed chats${times(n)}`,
  session_read: (n) => `Read ${counted(n, 'chat', 'chats')}`,
  secret_list: (n) => `Listed saved secrets${times(n)}`,
  WaitForScript: (n) => `Waited for a script${times(n)}`,
};

const ROUTINE_ALIASES = new Map([
  ['memory_search', 'library_search'],
  ['artifact_search', 'library_search'],
  ['memory_get', 'artifact_read'],
]);

/** The kind of read-only lookup a call is, when it is one; calls of one kind count together. */
export function routineKind(name?: string): string | undefined {
  const tool = droidexTool(name)?.tool ?? (isWaitForScriptTool(name) ? 'WaitForScript' : undefined);
  if (!tool) return undefined;
  // Searches of the Library and of its memory read as one kind, as do reads.
  const kind = ROUTINE_ALIASES.get(tool) ?? tool;
  return kind in ROUTINE_PHRASES ? kind : undefined;
}

// A folded run names up to three kinds; past that it names two and counts the
// rest of the lookups.
const NAMED_ROUTINE_KINDS = 3;

/** One line for a folded run of lookups: "Checked on the workers twice, read 2 handoffs". */
export function summarizeRoutine(kinds: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const runs = [...counts];
  const shown = runs.length > NAMED_ROUTINE_KINDS ? runs.slice(0, NAMED_ROUTINE_KINDS - 1) : runs;
  const named = shown.map(([kind, count]) => ROUTINE_PHRASES[kind](count));
  const rest = kinds.length - shown.reduce((sum, [, count]) => sum + count, 0);
  if (rest > 0) named.push(`${String(rest)} more ${rest === 1 ? 'lookup' : 'lookups'}`);
  return named
    .map((phrase, index) =>
      index === 0 ? phrase : phrase.charAt(0).toLowerCase() + phrase.slice(1),
    )
    .join(', ');
}

export type TodoStatus = 'completed' | 'in_progress' | 'pending';
export interface TodoItem {
  text: string;
  status: TodoStatus;
}

// Parse the model's TodoWrite payload. The `todos` field is a numbered,
// multi-line string where each line carries a status marker, e.g.
//   "1. [in_progress] Wire up the parser".
export function parseTodos(args: unknown): TodoItem[] {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const raw = typeof a.todos === 'string' ? a.todos : undefined;
  if (!raw) return [];
  const items: TodoItem[] = [];
  for (const line of raw.split('\n')) {
    const m = /\[(completed|in_progress|pending)\]\s*(.+?)\s*$/i.exec(line);
    if (!m) continue;
    items.push({ status: m[1].toLowerCase() as TodoStatus, text: m[2].trim() });
  }
  return items;
}

/* A tool that rewrites the agent's whole checklist. The Projects beta's
   `todo_add` and `todo_done`, still in saved chats, each handled one reminder,
   so they read as their own rows. */
export function isTodoTool(name = ''): boolean {
  return /todo/i.test(name) && !/todo_(add|done)$/.test(name);
}

// A directory listing (LS, list_directory) reads as a read, but its target is
// the directory and its output the entries — not a file's contents.
export function isListingTool(name?: string): boolean {
  return /(^|[^a-z])(ls|list|dir)([^a-z]|$)/i.test(name ?? '');
}

export interface TodoSnapshot {
  todos: TodoItem[];
  foundPayload: boolean;
}

// The model's current plan: the latest real Todo update wins, even if it emptied
// the list; partial/streaming calls without a `todos` payload are skipped so a
// half-arrived update never replaces the plan on screen.
export function latestTodoSnapshot(events: readonly TranscriptEvent[]): TodoSnapshot {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === 'tool_call' && isTodoTool(e.toolName) && hasTodoPayload(e.toolArgs)) {
      return { todos: parseTodos(e.toolArgs), foundPayload: true };
    }
  }
  return { todos: [], foundPayload: false };
}

// The step a plan is currently on: the running one, else the next unstarted one,
// else the final step once everything is done.
export function activeTodoIndex(todos: readonly TodoItem[]): number {
  const running = todos.findIndex((t) => t.status === 'in_progress');
  if (running >= 0) return running;
  const next = todos.findIndex((t) => t.status === 'pending');
  if (next >= 0) return next;
  return todos.length - 1;
}

// A real TodoWrite update carries the full list in its `todos` string (even when
// that list is empty); a partial/streaming tool_call lacks the field entirely.
// Lets callers honor an emptied list instead of falling back to a stale one.
export function hasTodoPayload(args: unknown): boolean {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  return typeof a.todos === 'string';
}

const ARG_SUMMARY_LIMIT = 80;

// One line saying what an uncategorised call was asked to do: the first
// argument that carries a value, named the way the row names the tool. Nested
// payloads stay in the expanded body, where the full arguments already live.
function toolArgumentSummary(args: Record<string, unknown>): string {
  let fallback = '';
  for (const [key, value] of Object.entries(args)) {
    // Words say more than a flag or a timeout, so a string wins outright and a
    // number or boolean is only kept in case nothing better turns up.
    if (typeof value === 'string' && value.trim()) return namedArgument(key, value.trim());
    if (!fallback && (typeof value === 'number' || typeof value === 'boolean'))
      fallback = namedArgument(key, String(value));
  }
  return fallback;
}

function namedArgument(key: string, value: string): string {
  const shown =
    value.length > ARG_SUMMARY_LIMIT ? `${value.slice(0, ARG_SUMMARY_LIMIT - 1)}\u2026` : value;
  return `${humanizeToolName(key).toLowerCase()} ${shown}`;
}

// Remove terminal ANSI/VT escape sequences from captured command output.
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex -- ESC, CSI and BEL are the characters being matched
  /[\u001b\u009b][[\]()#;?]*(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007|(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~])/g;

export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex -- ESC is the character being matched
  return s.replace(ANSI_PATTERN, '').replace(/\u001b[=>]/g, '');
}

export function safeJson(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return '<1s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${String(s)}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return rem ? `${String(m)}m ${String(rem)}s` : `${String(m)}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM ? `${String(h)}h ${String(remM)}m` : `${String(h)}h`;
}

// The history reader appends a "[truncated N chars]" sentinel when a single
// message exceeds its per-event cap. Strip that tail so the body renders as
// normal prose and the raw sentinel never shows in the message.
const TRUNCATION_RE = /\n*\[truncated (\d+) chars\]\s*$/;

export function parseTruncatedTail(text: string): { body: string; truncatedChars: number | null } {
  const m = TRUNCATION_RE.exec(text);
  if (!m) return { body: text, truncatedChars: null };
  return { body: text.slice(0, m.index).trimEnd(), truncatedChars: Number(m[1]) };
}

// MCP-style tool names carry a server prefix (`server___tool`, `mcp__server__tool`).
// Categories and labels come from the bare tool, so a namespaced fetch still
// routes as a fetch and `droidex-browser___browser_open` is not a "read".
function splitToolName(name: string): { server?: string; tool: string } {
  const tri = name.lastIndexOf('___');
  if (tri > 0 && tri + 3 < name.length)
    return { server: name.slice(0, tri), tool: name.slice(tri + 3) };
  const mcp = /^mcp__(.+?)__(.+)$/i.exec(name);
  if (mcp) return { server: mcp[1], tool: mcp[2] };
  return { tool: name };
}

// Lowercase word tokens of a tool name: `_`/`-`/`.`/space separators and
// camelCase boundaries all split ("FetchUrl" → ["fetch", "url"]). Word tokens
// keep "browser" distinct from "browse", so browser-automation tools never
// match the fetch patterns.
function toolNameTokens(name?: string): string[] {
  const bare = splitToolName((name ?? '').trim()).tool;
  return bare
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const WEB_WORDS = new Set(['web', 'internet', 'online']);
const SEARCH_ENGINES = new Set([
  'google',
  'bing',
  'brave',
  'tavily',
  'exa',
  'perplexity',
  'duckduckgo',
  'kagi',
  'serp',
  'serpapi',
]);

// A WebSearch tool call (as opposed to a plain URL fetch), identified by name.
// Matches web-flavoured search names across conventions (WebSearch, web_search,
// brave-web-search, mcp__tavily__tavily-search, …). A plain local "Search" or
// "Grep" tool stays false — a web/engine signal is required.
export function isWebSearchTool(name?: string): boolean {
  const tokens = toolNameTokens(name);
  if (tokens.length === 0) return false;
  if (tokens.some((t) => t === 'websearch' || t === 'searchweb')) return true;
  if (tokens.some((t) => SEARCH_ENGINES.has(t))) return true;
  const hasSearch = tokens.some((t) => t === 'search' || t === 'query');
  return hasSearch && tokens.some((t) => WEB_WORDS.has(t));
}

// The image card renders exactly the image generation calls providers emit.
// Matching a family of names would capture a caption or description tool too
// and hide the text it answered with; an MCP image tool can opt in explicitly
// when one needs the card.
export function isImageGenerationTool(name?: string): boolean {
  return name === 'image_generation' || name === 'GenerateImage';
}

const FETCH_WORDS = ['fetch', 'scrape', 'crawl', 'browse'];
const FETCH_VERBS = new Set([
  'open',
  'get',
  'load',
  'read',
  'visit',
  'download',
  'request',
  'goto',
]);
const URL_WORDS = new Set([
  'url',
  'uri',
  'link',
  'page',
  'site',
  'web',
  'webpage',
  'http',
  'https',
  'html',
]);

// A page-fetch tool (FetchUrl, WebFetch, open_url, mcp__fetch__fetch, …) — not
// a multi-result web search. Prefer this over cat === 'web' when the tool name
// is known; cat still works as a fallback for unnamed MCP/url tools that only
// carry a `url` arg. Browser-automation tools (browser_open, browser_navigate)
// are excluded: they drive a live page rather than fetch readable content.
export function isWebFetchTool(name?: string): boolean {
  if (isWebSearchTool(name)) return false;
  const tokens = toolNameTokens(name);
  if (tokens.length === 0 || tokens.includes('browser')) return false;
  const joined = tokens.join(' ');
  if (FETCH_WORDS.some((w) => joined.includes(w))) return true;
  if (tokens.some((t) => t === 'http' || t === 'https' || t === 'webpage')) return true;
  if (tokens.includes('web') && tokens.includes('page')) return true;
  const hasVerb = tokens.some((t) => FETCH_VERBS.has(t));
  const hasUrl = tokens.some((t) => URL_WORDS.has(t));
  return hasVerb && hasUrl;
}

function toolArgRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
}

export function toolArgString(args: unknown, key: string): string | undefined {
  const value = toolArgRecord(args)[key];
  return typeof value === 'string' ? value : undefined;
}

// The command line an exec tool ran, under whichever argument its harness uses.
export function shellCommandOf(args: unknown): string | undefined {
  return (
    toolArgString(args, 'command') ?? toolArgString(args, 'cmd') ?? toolArgString(args, 'script')
  );
}

export function toolArgStringArray(args: unknown, key: string): string[] {
  const value = toolArgRecord(args)[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
