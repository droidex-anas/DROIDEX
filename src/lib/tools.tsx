import { isRecord, type TranscriptEvent } from '@droidex/protocol';
import { browserToolOf, describeBrowserCall } from './browserTools';
import { isChildSessionTool } from './childSessionEvents';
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

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

export function toolMeta(name?: string, args?: unknown): { cat: ToolCat; detail: string } {
  const a = toolArgRecord(args);
  const file = firstString(a, ['file_path', 'path', 'filename', 'target_file']);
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
function humanizeToolName(tool: string): string {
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

export function describeToolCall(name?: string, args?: unknown): ToolCallLabel {
  const { cat, detail } = toolMeta(name, args);
  const a = toolArgRecord(args);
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

/* A tool that rewrites the agent's whole checklist. A project's `todo_add` and
   `todo_done` each handle one reminder, so they read as their own rows. */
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
  if (tri > 0 && tri + 3 < name.length) {
    return { server: name.slice(0, tri), tool: name.slice(tri + 3) };
  }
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
