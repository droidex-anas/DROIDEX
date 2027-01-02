import { isRecord, type TranscriptEvent } from '@droidex/protocol';
import { browserToolOf, describeBrowserCall } from './browserTools';
import { isChildSessionTool } from './childSessionEvents';
import { describeComputerUse, isComputerUseTool } from './computerUseTool';
import { describeSimulatorCall, isSimulatorTool } from './simulatorTool';
import { splitToolName } from './toolNames';
import { pathFileName } from './pathDisplay';
export { isChildSessionTool } from './childSessionEvents';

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

const CAT_LABEL: Record<ToolCat, string> = {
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
const FILE_PATH_ARGS = ['file_path', 'path', 'filename', 'target_file'];

function toolCategory(
  name: string | undefined,
  args: unknown,
  { file, pattern, query }: { file?: string; pattern?: string; query?: string },
): ToolCat {
  const { server, tool } = splitToolName(name ?? '');
  if (DROIDEX_MCP_SERVER.test(server ?? '') || isSimulatorTool(name)) return 'other';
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

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

export function toolMeta(name?: string, args?: unknown): { cat: ToolCat; detail: string } {
  const a = toolArgRecord(args);
  const file = firstString(a, FILE_PATH_ARGS);
  const pattern = firstString(a, ['pattern', 'glob']);
  const query = firstString(a, ['query']);
  const detail =
    file ??
    firstString(a, [
      'command',
      'cmd',
      'script',
      'pattern',
      'glob',
      'query',
      'url',
      'subagent_type',
      'subagentType',
      'description',
      'skill',
    ]) ??
    '';
  return { cat: toolCategory(name, args, { file, pattern, query }), detail };
}

export function isFileExploration(name: string | undefined, args: unknown, cat: ToolCat): boolean {
  if (cat !== 'read' && cat !== 'search') return false;
  const { server } = splitToolName(name ?? '');
  return !server || Boolean(firstString(toolArgRecord(args), FILE_PATH_ARGS));
}

export interface ToolCallLabel {
  // "Read", "Ran", "Searched" — or the tool's own name, made readable, when
  // it fits no category.
  verb: string;
  // The same action while the call is still in flight: "Reading", "Running".
  liveVerb: string;
  object: string;
  objectKind: 'path' | 'command' | 'text' | 'none';
  // Where it happened ("on Linux PC"), which stays when a long object is cut.
  where?: string;
  // A quiet word at the end, such as what was kept back.
  note?: string;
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
  if (has(FILE_PATH_ARGS)) return 'path';
  if (has(['command', 'cmd', 'script'])) return 'command';
  return 'text';
}

// Past this many, a row of loaded tools says how many instead of naming each.
const NAMED_LOADED_TOOLS = 3;

/** A tool a tool search loaded, by its readable name and server. */
export interface LoadedTool {
  name: string;
  server?: string;
}

// `mcp__server__tool`, `server___tool`, or Droid's `server__tool`.
export function loadedTool(entry: string): LoadedTool {
  const { server, tool } = splitToolName(entry);
  return { name: humanizeToolName(tool), ...(server && { server: serverLabel(server) }) };
}

// DROIDEX's own servers go by the names the app gives them ("Library"); its
// chats and Projects server is the app itself.
function serverLabel(server: string): string {
  const own = /^droidex[_-](.+)$/.exec(server)?.[1];
  if (own) return own === 'sessions' ? 'DROIDEX' : humanizeToolName(own);
  return server.replace(/[_-]+/g, ' ');
}

/** The tools a tool search that names them (`select:server__a,server__b`) loaded. */
export function selectedToolsOf(name: string | undefined, args: unknown): string[] {
  // `ToolSearch` on Claude Code and Droid; other harnesses may spell it `tool_search`.
  if (name?.replace(/[^a-z]/gi, '').toLowerCase() !== 'toolsearch') return [];
  const query = toolArgString(args, 'query')?.trim() ?? '';
  const match = /^select:(.+)$/i.exec(query);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function loadedToolsOf(name: string | undefined, args: unknown): LoadedTool[] {
  return selectedToolsOf(name, args).map(loadedTool);
}

// A tool search that names its tools loads those definitions rather than
// searching, so it reads as the tools it loaded, by their readable names,
// with the server as the source when they all share one.
function loadedTools(
  name: string | undefined,
  args: Record<string, unknown>,
): ToolCallLabel | null {
  const { server: own, tool } = splitToolName(name ?? '');
  // The loader DROIDEX's own servers offer a harness that has no tool search.
  if (tool === 'load_tools' && own?.startsWith('droidex-'))
    return {
      verb: 'Loaded',
      liveVerb: 'Loading',
      object: 'tools',
      objectKind: 'text',
      source: serverLabel(own),
    };
  const tools = loadedToolsOf(name, args);
  if (tools.length === 0) return null;
  const servers = new Set(tools.map((tool) => tool.server));
  const [server] = servers;
  return {
    verb: 'Loaded',
    liveVerb: 'Loading',
    object:
      tools.length > NAMED_LOADED_TOOLS
        ? `${String(tools.length)} tools`
        : tools.map((tool) => tool.name).join(', '),
    objectKind: 'text',
    source: servers.size === 1 ? server : undefined,
  };
}

/** Whether a loaded-tools row already names each tool and their one server. */
export function namesEveryLoadedTool(name: string | undefined, args: unknown): boolean {
  const tools = loadedToolsOf(name, args);
  return (
    tools.length > 0 &&
    tools.length <= NAMED_LOADED_TOOLS &&
    new Set(tools.map((tool) => tool.server)).size === 1
  );
}

const SCRIPT_INPUT_OPENER = /^\/\/\s*@input:\s*\S+\s*<<\s*['"]?([^'"\s]+)['"]?\s*$/;

// Droid's code-mode runner.
// Matched only as unnamespaced first-party tools so an MCP server's own script
// tool keeps its server mark and name.
export function isScriptTool(name?: string): boolean {
  const { server, tool } = splitToolName((name ?? '').trim());
  return !server && tool.toLowerCase() === 'script';
}

/** What Droid's observer waits on, checks or stops: `WaitFor` a script or a
 *  background agent, `WaitForScript` (its name in older chats) only a script. */
export function waitToolTarget(name?: string): 'background work' | 'script' | undefined {
  const { server, tool } = splitToolName((name ?? '').trim());
  if (server) return undefined;
  if (tool.toLowerCase() === 'waitfor') return 'background work';
  return tool.toLowerCase() === 'waitforscript' ? 'script' : undefined;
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
  const target = waitToolTarget(name);
  if (target) {
    const action = typeof args.action === 'string' ? args.action : 'wait';
    if (action === 'kill') {
      return {
        verb: `Stopped ${target}`,
        liveVerb: `Stopping ${target}`,
        object: '',
        objectKind: 'none',
      };
    }
    if (action === 'status') {
      return {
        verb: `Checked ${target}`,
        liveVerb: `Checking ${target}`,
        object: '',
        objectKind: 'none',
      };
    }
    return {
      verb: `Waited for ${target}`,
      liveVerb: `Waiting for ${target}`,
      object: '',
      objectKind: 'none',
    };
  }
  return null;
}

/** What a finished call came back with, for the labels that name what it acted on. */
export interface ToolCallOutcome {
  output?: string;
  failed?: boolean;
}

export type ProjectToolLabel = (
  tool: string,
  args: Record<string, unknown>,
  outcome: ToolCallOutcome,
) => ToolCallLabel;

export function describeToolCall(
  name?: string,
  args?: unknown,
  outcome: ToolCallOutcome = {},
  labelProjectTool?: ProjectToolLabel,
): ToolCallLabel {
  const label = labelToolCall(name, args, outcome, labelProjectTool);
  // DROIDEX's own tools already say what they did not do ("Didn't start"), and
  // a command that failed on another PC still ran.
  if (!outcome.failed || label.verb.startsWith("Didn't") || droidexTool(name)?.tool === 'run_on')
    return label;
  // A server's tool goes by its own name ("Couldn't create issue"); a
  // first-party one by what it does ("Couldn't read").
  const { cat } = toolMeta(name, args);
  const { server, tool } = splitToolName(name ?? '');
  const action =
    server || cat === 'other' ? humanizeToolName(droidexTool(name)?.tool ?? tool) : CAT_LABEL[cat];
  return { ...label, verb: `Couldn't ${action.toLowerCase() || 'run the tool'}` };
}

function labelToolCall(
  name: string | undefined,
  args: unknown,
  outcome: ToolCallOutcome,
  labelProjectTool: ProjectToolLabel | undefined,
): ToolCallLabel {
  const { cat, detail } = toolMeta(name, args);
  const a = toolArgRecord(args);
  const droidex = droidexTool(name);
  if (droidex?.family === 'chat') return chatToolLabel(droidex.tool, a, outcome);
  if (droidex?.family === 'project') {
    if (labelProjectTool) return labelProjectTool(droidex.tool, a, outcome);
    const label = humanizeToolName(droidex.tool);
    const object = detail || toolArgumentSummary(a);
    return { verb: label, liveVerb: label, object, objectKind: object ? 'text' : 'none' };
  }
  if (droidex?.family === 'library') return libraryToolLabel(droidex.tool, a, outcome);
  const computerStep = isComputerUseTool(name) ? describeComputerUse(a) : null;
  if (computerStep) return phrase(outcome.failed, computerStep.verbs, computerStep.app);
  const simulatorStep = isSimulatorTool(name)
    ? describeSimulatorCall(name, a, outcome.output)
    : null;
  if (simulatorStep) {
    const { verbs, thing, object, isRefused } = simulatorStep;
    return phrase(isRefused || outcome.failed, verbs, thing, object);
  }
  const { server, tool } = splitToolName(name ?? '');
  if (DROIDEX_MCP_SERVER.test(server ?? '')) return droidexMcpLabel(tool, a, outcome);
  const loaded = loadedTools(name, a);
  if (loaded) return loaded;
  const scriptCall = describeScriptCall(name, a);
  if (scriptCall) return scriptCall;
  const objectKind = toolObjectKind(detail, a);
  // Every namespaced tool names its server, categorised or not, so a GitHub
  // server's create call can wear the octocat like its uncategorised siblings.
  const source = server ? serverLabel(server) : undefined;
  // The app's own browser tools say what the agent did on the page.
  const browserTool = browserToolOf(name);
  const step = browserTool ? describeBrowserCall(browserTool, a) : null;
  if (step) {
    const { failedVerb, ...label } = step;
    const verb = outcome.failed ? failedVerb : label.verb;
    return { ...label, verb, objectKind: label.object ? 'text' : 'none', source };
  }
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
    server: 'droidex-sessions',
    pattern:
      /^(session_(?:list|read|send|stop)|run_(?:on|stop)|check_limits|secret_(?:request|run|connect|list)|pr_watch_(?:set|status)|task_(?:suggest|withdraw)|teammate_save)$/,
  },
  {
    family: 'project',
    server: 'droidex-project',
    pattern:
      /^(library_search|library_add|start_agent|route|check_limits|message_agent|answer_agent|interrupt_agent|list_agents|read_handoff|resolve_task|update_plan|remember|pr_status|pr_watch_set|pr_watch_status|set_wake|ask_user|close_question|notify_user|rescue|move_task|report|ask|read_team|write_note|request_gate|read_transcript)$/,
  },
  {
    family: 'library',
    server: 'droidex-library',
    pattern: /^(memory_(?:search|get|note|remember|update|retire)|artifact_(?:save|search|read))$/,
  },
] as const;
const STARTED_TITLE_CHARS = 24;

export interface DroidexTool {
  family: (typeof DROIDEX_TOOLS)[number]['family'];
  tool: string;
}

export function droidexTool(name?: string): DroidexTool | undefined {
  const { server, tool } = splitToolName(name ?? '');
  for (const entry of DROIDEX_TOOLS) {
    if (server === entry.server && entry.pattern.test(tool)) return { family: entry.family, tool };
  }
  return undefined;
}

interface ToolEvent {
  kind?: string;
  toolName?: string;
  toolArgs?: unknown;
  toolUseId?: string;
  text?: string;
}

/** Which of DROIDEX's own chat tools a call is for. */
export function chatTool(event: ToolEvent): string | undefined {
  const { server, tool } = splitToolName(event.toolName ?? '');
  return event.kind === 'tool_call' && server === 'droidex-sessions' ? tool : undefined;
}

/** A chat started from this one, or a teammate given a message: session_start, session_send, or thread_spawn in chats recorded before its rename. `events` hold its result. */
export function isSpawnCall(event: ToolEvent, events: readonly ToolEvent[]): boolean {
  const tool = chatTool(event);
  if (tool !== 'session_send') return tool === 'session_start' || tool === 'thread_spawn';
  const result = events.find(
    ({ kind, toolUseId }) => kind === 'tool_result' && toolUseId === event.toolUseId,
  );
  return messagedTeammate(event, result) !== undefined;
}

/** Whether a command failed on another PC. Its call got through, so the result is no error. */
export function isFailedRun(event: ToolEvent, output: string | undefined): boolean {
  if (chatTool(event) !== 'run_on') return false;
  const { status, exitCode } = toolResult(output);
  return status === 'failed' || (status === 'finished' && exitCode !== 0);
}

/** An agent making or changing a teammate for the user. */
export function isTeammateSaveCall(event: ToolEvent): boolean {
  return chatTool(event) === 'teammate_save';
}

/** The teammate a settled call changed, or proposes as a new one; null when it was refused or only read. */
export function savedTeammate(text: string | undefined): { id: string; isNew: boolean } | null {
  const { saved, teammateId, proposed } = toolResult(text);
  if (typeof proposed === 'object' && proposed && 'id' in proposed)
    return { id: String(proposed.id), isNew: true };
  return saved === 'changed' && typeof teammateId === 'string'
    ? { id: teammateId, isNew: false }
    : null;
}

const CHAT_ID = /^[\da-f]{8}-[\da-f-]{27}$/i;

/** The teammate a message names in place of a chat. */
function nameSentTo(args: unknown): string | undefined {
  const name = toolArgString(args, 'sessionId')?.trim();
  return name && !CHAT_ID.test(name) ? name : undefined;
}

/** The teammate an agent passed a message on to, by its name, or by the id of a chat of its that `result` then names. */
export function messagedTeammate(event: ToolEvent, result?: ToolEvent): string | undefined {
  if (chatTool(event) !== 'session_send') return;
  const name = nameSentTo(event.toolArgs);
  if (name) return name;
  return spawnedChat(result?.text)?.teammate;
}

export interface SpawnedChat {
  id: string;
  title?: string;
  /** The one it is with, whose answer comes back by itself. */
  teammate?: string;
  reportBack: boolean;
  /** Accepted, but waiting for a place to run: its chat does not exist yet. */
  waiting: boolean;
}

/** What a settled spawn started, as the tool reported it; null for a refusal. */
export function spawnedChat(text: string | undefined): SpawnedChat | null {
  const result = toolResult(text);
  // An older thread_spawn named its agent by threadId; session_start never does.
  const id = result.threadId ?? result.sessionId;
  if (result.ok !== true || typeof id !== 'string') return null;
  return {
    id,
    reportBack: (result.report_back ?? result.reportBack) === true,
    waiting: result.delivery === 'waiting',
    ...(typeof result.title === 'string' ? { title: result.title } : {}),
    ...(typeof result.teammate === 'string' ? { teammate: result.teammate } : {}),
  };
}

/** A lead's notify_user call: words for the user, shown as the lead's own. */
export function isProjectUpdateCall(event: { kind?: string; toolName?: string }): boolean {
  if (event.kind !== 'tool_call') return false;
  const droidex = droidexTool(event.toolName);
  return droidex?.family === 'project' && droidex.tool === 'notify_user';
}

/** The lead's updates that reached the user: notify_user calls whose own result came back clean. */
export function postedProjectUpdates(events: readonly TranscriptEvent[]): TranscriptEvent[] {
  const posted = new Set(
    events.flatMap((event) =>
      event.kind === 'tool_result' && event.toolUseId && !event.isError && !event.interrupted
        ? [event.toolUseId]
        : [],
    ),
  );
  return events.filter(
    (event) =>
      isProjectUpdateCall(event) && event.toolUseId !== undefined && posted.has(event.toolUseId),
  );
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

export const READ: Verbs = ['Read', 'Reading', 'read'];
export const CHECKED: Verbs = ['Checked', 'Checking', 'check'];

const DROIDEX_MCP_SERVER = /^droidex-(sessions|project|library|automations|canvas)$/;
const DROIDEX_ACTIONS = new Map<string, Verbs>([
  ['add', ['Added', 'Adding', 'add']],
  ['annotate', ['Annotated', 'Annotating', 'annotate']],
  ['answer', ['Answered', 'Answering', 'answer']],
  ['apply', ['Applied', 'Applying', 'apply']],
  ['approve', ['Approved', 'Approving', 'approve']],
  ['arrange', ['Arranged', 'Arranging', 'arrange']],
  ['brief', ['Recorded', 'Recording', 'record']],
  ['check', CHECKED],
  ['configure', ['Configured', 'Configuring', 'configure']],
  ['create', ['Created', 'Creating', 'create']],
  ['delete', ['Deleted', 'Deleting', 'delete']],
  ['done', ['Completed', 'Completing', 'complete']],
  ['edit', ['Edited', 'Editing', 'edit']],
  ['export', ['Exported', 'Exporting', 'export']],
  ['guide', ['Guided', 'Guiding', 'guide']],
  ['import_image', ['Imported image into', 'Importing image into', 'import image into']],
  ['list', ['Listed', 'Listing', 'list']],
  ['mark', ['Marked', 'Marking', 'mark']],
  ['pause', ['Paused', 'Pausing', 'pause']],
  ['propose', ['Proposed', 'Proposing', 'propose']],
  ['read', READ],
  ['remove', ['Removed', 'Removing', 'remove']],
  ['resume', ['Resumed', 'Resuming', 'resume']],
  ['run_now', ['Ran', 'Running', 'run']],
  ['save', ['Saved', 'Saving', 'save']],
  ['send', ['Messaged', 'Messaging', 'message']],
  ['set_enabled', ['Updated', 'Updating', 'update']],
  ['source', READ],
  ['spawn', ['Started', 'Starting', 'start']],
  ['start', ['Started', 'Starting', 'start']],
  ['stop', ['Stopped', 'Stopping', 'stop']],
  ['update', ['Updated', 'Updating', 'update']],
  ['view', ['Viewed', 'Viewing', 'view']],
  ['write', ['Wrote to', 'Writing to', 'write to']],
]);

function droidexMcpTarget(args: Record<string, unknown>): string {
  const targets = [
    'title',
    'name',
    'query',
    'text',
    'topic',
    'brief',
    'sessionId',
    'threadId',
    'designId',
    'id',
    'prompt',
  ];
  const target = targets.map((key) => toolArgString(args, key)).find((value) => value?.trim());
  const model = [
    firstString(args, ['harness', 'provider']),
    firstString(args, ['model', 'modelId']),
  ]
    .filter(Boolean)
    .join(' ');
  const preview = target?.replace(/\s+/g, ' ').trim() ?? '';
  const shortened =
    preview.length > ARG_SUMMARY_LIMIT
      ? `${preview.slice(0, ARG_SUMMARY_LIMIT - 1).trimEnd()}…`
      : preview;
  return [shortened, model, args.report_back === true ? 'reports here' : '']
    .filter(Boolean)
    .join(' · ');
}

function droidexAction(
  action: string,
  args: Record<string, unknown>,
  output?: string,
): Verbs | undefined {
  if (action === 'set_enabled' && typeof args.enabled === 'boolean')
    return args.enabled ? ['Resumed', 'Resuming', 'resume'] : ['Paused', 'Pausing', 'pause'];
  const verbs = DROIDEX_ACTIONS.get(action);
  if (!verbs || !['start', 'run_now', 'spawn'].includes(action)) return verbs;
  const result = toolResult(output);
  return result.delivery === 'waiting' || result.status === 'queued' || result.state === 'queued'
    ? ['Queued', verbs[1], verbs[2]]
    : verbs;
}

function droidexMcpLabel(
  tool: string,
  args: Record<string, unknown>,
  { output, failed }: ToolCallOutcome,
): ToolCallLabel {
  const [, subject = '', action = ''] = /^(design_system|[^_]+)_(.+)$/.exec(tool) ?? [];
  let noun = subject.replaceAll('_', ' ');
  if (subject === 'todo') noun = 'to-do';
  if (subject === 'session') noun = 'a chat';
  const thing = action === 'list' || action === 'mark' ? `${noun}s` : noun;
  const verbs = droidexAction(action, args, output);
  const object = droidexMcpTarget(args);
  const detail = object ? `· ${object}` : '';
  if (action === 'approve' && args.decision === 'deny')
    return phrase(failed, ['Denied', 'Denying', 'deny'], 'thread request', detail);
  if (verbs) return phrase(failed, verbs, action === 'brief' ? 'project brief' : thing, detail);
  const label = humanizeToolName(tool);
  return said(failed, label, label, detail, `Didn't run ${label.toLowerCase()}`);
}

// A pull request's number, given as one or read from its URL.
export function pullNumber(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? /\/pull\/(\d+)/.exec(value)?.[1] : undefined;
}

const PR_WATCH_VERBS = new Map<unknown, Verbs>([
  ['fix', ['Turned on Auto-fix for', 'Turning on Auto-fix for', 'turn on Auto-fix for']],
  ['once', ['Awaiting checks on', 'Awaiting checks on', 'await checks on']],
  ['notify', ['Watching', 'Watching', 'watch']],
  ['off', ['Stopped watching', 'Stopping its watch on', 'stop watching']],
]);

export function prWatchLabel(
  tool: string,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  failed: boolean | undefined,
): ToolCallLabel {
  const watches = Array.isArray(result.watches) ? result.watches.map(recordOf) : [];
  const pr =
    pullNumber(args.pr) ?? (watches.length === 1 ? pullNumber(watches[0].prNumber) : undefined);
  const object = pr ? `PR #${pr}` : 'its pull requests';
  if (tool === 'pr_watch_status') return phrase(failed, CHECKED, '', object);
  return phrase(failed, PR_WATCH_VERBS.get(args.mode) ?? CHECKED, '', object);
}

export function cutTitle(value: unknown): string {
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
    case 'session_list':
      return phrase(failed, ['Listed', 'Listing', 'list'], 'chats');
    case 'session_read':
      return typeof args.wait_seconds === 'number' && args.wait_seconds > 0
        ? phrase(failed, ['Waited', 'Waiting', 'wait'], 'on', title)
        : phrase(failed, READ, '', title);
    case 'session_send':
      return sendLabel(args, answer.delivery, answer.title ?? nameSentTo(args) ?? title, failed);
    case 'session_stop':
      return phrase(failed, ['Stopped', 'Stopping', 'stop'], '', title);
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
    case 'run_on':
      return runLabel(args, toolResult(output), failed);
    case 'run_stop':
      return phrase(
        failed,
        ['Stopped', 'Stopping', 'stop'],
        'a run on',
        cutTitle(toolResult(output).pc) || 'another PC',
      );
    case 'secret_connect':
      return phrase(
        failed,
        ['Set up', 'Setting up', 'set up'],
        '',
        cutTitle(args.name) || 'a saved key',
      );
    case 'secret_list':
      return phrase(failed, ['Listed', 'Listing', 'list'], 'saved secrets');
    case 'teammate_save': {
      const name = cutTitle(args.name) || cutTitle(args.teammate) || 'a teammate';
      const isRead = !failed && output !== undefined && savedTeammate(output) === null;
      return phrase(failed, isRead ? READ : ['Saved', 'Saving', 'save'], '', name);
    }
    case 'task_suggest':
      return phrase(
        failed,
        ['Suggested', 'Suggesting', 'suggest'],
        '',
        cutTitle(args.title) || 'a task',
      );
    case 'task_withdraw':
      return phrase(
        failed,
        ['Took back', 'Taking back', 'take back'],
        '',
        cutTitle(args.title) || 'a task',
      );
    case 'pr_watch_set':
    case 'pr_watch_status':
      return prWatchLabel(tool, args, toolResult(output), failed);
    default:
      return phrase(failed, CHECKED, 'usage limits');
  }
}

const RUN_VERBS = new Map<unknown, string>([
  // Its result comes later, as a report.
  ['running', 'Started'],
  ['stopped', 'Stopped'],
  // It may never have started there. A command that ends with an error is finished.
  ['failed', "Couldn't finish"],
]);
// An agent can name a PC by its id, which says nothing to the reader.
const PC_ID = /^[\w-]{43}$/;

function runLabel(
  args: Record<string, unknown>,
  { status, pc, notSentCount }: Record<string, unknown>,
  failed: boolean | undefined,
): ToolCallLabel {
  const named = pc ?? toolArgString(args, 'pc')?.replace(PC_ID, '');
  const command = toolArgString(args, 'command') ?? '';
  return {
    verb: failed && !status ? "Didn't run" : (RUN_VERBS.get(status) ?? 'Ran'),
    liveVerb: 'Running',
    object: command,
    objectKind: command ? 'command' : 'none',
    where: `on ${typeof named === 'string' && named ? named : 'another PC'}`,
    ...(typeof notSentCount === 'number' && notSentCount > 0
      ? { note: `${counted(notSentCount, 'private file', 'private files')} stayed here` }
      : {}),
  };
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

// Done, live, and the bare verb a refusal negates: "Didn't check".
export type Verbs = [done: string, live: string, base: string];

export function phrase(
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
      return phrase(failed, READ, 'a Library memory');
    case 'artifact_read':
      return phrase(failed, READ, '', quoted(toolResult(output).title) || 'a Library artifact');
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

export function toolResult(output?: string): Record<string, unknown> {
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
  pr_watch_status: (n) => `Checked its pull requests${times(n)}`,
  library_search: (n) => `Searched the Library${times(n)}`,
  artifact_read: (n) => `Read ${counted(n, 'Library entry', 'Library entries')}`,
  session_list: (n) => `Listed chats${times(n)}`,
  session_read: (n) => `Read ${counted(n, 'chat', 'chats')}`,
  secret_list: (n) => `Listed saved secrets${times(n)}`,
  'background work': (n) => `Waited for background work${times(n)}`,
  script: (n) => `Waited for a script${times(n)}`,
};

const ROUTINE_ALIASES = new Map([
  ['memory_search', 'library_search'],
  ['artifact_search', 'library_search'],
  ['memory_get', 'artifact_read'],
]);

/** The kind of read-only lookup a call is, when it is one; calls of one kind count together. */
export function routineKind(name?: string, args?: unknown): string | undefined {
  const target = waitToolTarget(name);
  const tool = droidexTool(name)?.tool ?? target;
  // Waiting or reading a status only looks; killing it is an action.
  const action = toolArgString(args, 'action');
  if (target && action !== undefined && action !== 'wait' && action !== 'status') return undefined;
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

function toTodoStatus(raw: string): TodoStatus | undefined {
  const lower = raw.toLowerCase();
  if (lower === 'completed' || lower === 'in_progress' || lower === 'pending') return lower;
  return undefined;
}

// Parse the model's TodoWrite payload. The `todos` field is a numbered,
// multi-line string where each line carries a status marker, e.g.
//   "1. [in_progress] Wire up the parser".
export function parseTodos(args: unknown): TodoItem[] {
  const raw = toolArgString(args, 'todos');
  if (!raw) return [];
  const items: TodoItem[] = [];
  for (const line of raw.split('\n')) {
    const m = /\[(completed|in_progress|pending)\]\s*(.+?)\s*$/i.exec(line);
    const status = m ? toTodoStatus(m[1]) : undefined;
    if (!m || !status) continue;
    items.push({ status, text: m[2].trim() });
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
  return toolArgString(args, 'todos') !== undefined;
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
    if (!fallback && (typeof value === 'number' || typeof value === 'boolean')) {
      fallback = namedArgument(key, String(value));
    }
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

export function stripAnsi(s: string, replacement = ''): string {
  // eslint-disable-next-line no-control-regex -- ESC is the character being matched
  return s.replace(ANSI_PATTERN, replacement).replace(/\u001b[=>]/g, replacement);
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

export function toolArgRecord(args: unknown): Record<string, unknown> {
  return isRecord(args) ? args : {};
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

// Droid asks through `AskUser`, Claude through `AskUserQuestion`. A question
// Codex asks while working is recorded as an `AskUser` call too.
export function isQuestionTool(name?: string): boolean {
  return name === 'AskUser' || name === 'AskUserQuestion';
}
