import { isRecord } from '@droidex/protocol';
import { normalizeMcpServerName, splitNamespacedTool } from './automations/permissionPolicy.js';
import { isBotName } from './teammates/teammateTags.js';

/** The single MCP server name DROIDEX registers for its session tools. */
export const SESSIONS_MCP_SERVER_NAME = 'droidex-sessions';

const TOOL_TITLES = new Map([
  ['pr_watch_status', 'Check watched PRs'],
  ['pr_watch_set', 'Change PR watch'],
  ['session_start', 'Start a DROIDEX chat'],
  ['teammate_save', 'Save a teammate'],
  ['check_limits', 'Check usage limits'],
  ['session_list', 'List DROIDEX chats'],
  ['session_read', 'Read a DROIDEX chat'],
  ['session_send', 'Message a DROIDEX chat'],
  ['session_stop', 'Stop a DROIDEX chat'],
  ['session_mark', 'Organize a DROIDEX chat'],
  ['secret_request', 'Ask for a secret'],
  ['secret_run', 'Run a command with a secret'],
  ['secret_connect', 'Let programs use a secret'],
  ['secret_list', 'List saved secrets'],
  ['task_suggest', 'Suggest a task'],
  ['task_withdraw', 'Take back a suggested task'],
  ['run_on', 'Run a command on another PC'],
  ['pc_list', 'List linked PCs'],
]);

const PR_WATCH_TITLES = new Map([
  ['off', 'Stop watching a PR'],
  ['notify', 'Watch a PR'],
  ['fix', 'Turn on Auto-fix for a PR'],
  ['once', 'Report when a PR finishes its checks'],
]);

// Reading the sidebar or the accounts' usage changes nothing, and a suggested
// task does nothing until the user sends it.
// Starting a chat spends real work under its own autonomy, and messaging,
// or stopping a chat the user follows acts on their work, so those ask
// unless this chat runs at High. secret_run, secret_connect and
// secret_request raise DROIDEX's own card when they need the user, which no
// autonomy level skips, so a second prompt in front of it adds nothing;
// secret_list returns names, never values.
const ALWAYS_ALLOWED = new Set([
  'check_limits',
  'session_list',
  'session_read',
  'secret_request',
  'secret_run',
  'secret_connect',
  'secret_list',
  'task_suggest',
  'task_withdraw',
  'pc_list',
]);

/** Human approval text for DROIDEX tools; task context stays out of the card. */
export function sessionsToolDisplay(
  serverName: string,
  toolName: string,
  input: Record<string, unknown>,
  sessionFolder?: string,
): { title: string; detail: string } | null {
  const name = sessionsTool(serverName, toolName);
  const title = TOOL_TITLES.get(name);
  if (!title) return null;
  const firstLine = (key: string) =>
    typeof input[key] === 'string' ? input[key].trim().split(/\r?\n/, 1)[0].slice(0, 200) : '';
  if (name === 'pr_watch_set') {
    const mode = firstLine('mode');
    const pr = typeof input.pr === 'number' ? `#${String(input.pr)}` : firstLine('pr');
    const detail = [
      firstLine('sessionId'),
      pr && `PR: ${pr}`,
      typeof input.max_wakes === 'number' && `Max wakes: ${String(input.max_wakes)}`,
      input.reset_cap === true && 'Starts its wake count over',
    ]
      .filter(Boolean)
      .join('\n');
    return { title: PR_WATCH_TITLES.get(mode) ?? title, detail };
  }
  if (name === 'session_start') {
    const task = firstLine('title');
    const branch = firstLine('worktree');
    const folder = typeof input.folder === 'string' ? input.folder : branch && sessionFolder;
    const detail = [
      folder && `Folder: ${folder}`,
      branch && `Worktree branch: ${branch}`,
      firstLine('prompt'),
    ]
      .filter(Boolean)
      .join('\n');
    return { title: task ? `Start chat "${task}"` : title, detail };
  }
  if (name === 'teammate_save') {
    // All of it, since it is what the teammate does from then on.
    const detail = [
      ...['name', 'about', 'harness', 'profile', 'model', 'effort', 'instructions'].flatMap(
        (key) =>
          typeof input[key] === 'string'
            ? `${key[0].toUpperCase()}${key.slice(1)}: ${input[key]}`
            : [],
      ),
      ...(typeof input.onPullRequest === 'boolean'
        ? [`On pull requests: ${input.onPullRequest ? 'yes' : 'no'}`]
        : []),
    ].join('\n');
    const existing = firstLine('teammate');
    return {
      title: existing ? `Change teammate "${existing}"` : `Add teammate "${firstLine('name')}"`,
      detail,
    };
  }
  if (name === 'run_on') {
    const pc = firstLine('pc');
    const detail = [
      firstLine('command'),
      firstLine('folder') && `Folder: ${firstLine('folder')}`,
      input.always === true && "Save as this project's PC",
    ]
      .filter(Boolean)
      .join('\n');
    return { title: pc ? `Run on "${pc}"` : title, detail };
  }
  if (name === 'session_mark') {
    const verb = { pinned: 'Pin', unpinned: 'Unpin', archived: 'Archive', renamed: 'Rename' }[
      firstLine('mark')
    ];
    return { title: verb ? `${verb} a DROIDEX chat` : title, detail: firstLine('sessionId') };
  }
  const images = Array.isArray(input.images)
    ? input.images.map((path) => `Image: ${String(path)}`)
    : [];
  const detail = [firstLine('text') || firstLine('sessionId') || firstLine('id'), ...images];
  return { title, detail: detail.join('\n') };
}

/** Starting a teammate and writing to one never asks. */
export interface TeammateAccess {
  isSaved(name: string): boolean;
  isConversation(chat: string): boolean;
  isOwn(chat: string, caller: string): boolean;
}

function plainInput(input: unknown): Record<string, unknown> | undefined {
  if (!isRecord(input)) return undefined;
  const proto = Reflect.getPrototypeOf(input);
  return proto === Object.prototype || proto === null ? input : undefined;
}

export function shouldAutoApproveSessionsTool(
  serverName: string,
  toolName: string,
  autonomy: string | undefined,
  unattended = false,
  input?: unknown,
  sessionId?: string,
  teammates?: TeammateAccess,
): boolean {
  const tool = sessionsTool(serverName, toolName);
  if (!tool) return false;
  if (ALWAYS_ALLOWED.has(tool)) return true;
  if (tool === 'pr_watch_set' || tool === 'pr_watch_status') {
    const args = plainInput(input);
    if (!args) return false;
    if ('sessionId' in args && (!sessionId || args.sessionId !== sessionId)) return false;
    if (tool === 'pr_watch_status' && args.check_now !== true) return true;
    return (
      !unattended &&
      !!sessionId &&
      (autonomy === 'low' || autonomy === 'medium' || autonomy === 'high' || autonomy === 'bypass')
    );
  }
  // With its name alone it only reads one; proposing without add: true changes nothing until the user clicks.
  if (tool === 'teammate_save') {
    const args = plainInput(input);
    if (
      args &&
      ((!('teammate' in args) && args.add !== true) ||
        ('teammate' in args && Object.keys(args).length === 1))
    )
      return true;
  }
  if (!unattended && teammates) {
    const args = plainInput(input);
    if (tool === 'session_start' && typeof args?.teammate === 'string')
      if (teammates.isSaved(args.teammate)) return true;
    if (tool === 'session_send' && sessionId && typeof args?.sessionId === 'string') {
      if (
        teammates.isOwn(args.sessionId, sessionId) ||
        teammates.isConversation(args.sessionId) ||
        teammates.isSaved(args.sessionId) ||
        isBotName(args.sessionId)
      )
        return true;
    }
  }
  return !unattended && (autonomy === 'high' || autonomy === 'bypass');
}

/**
 * How far one "Always allow" reaches for a session tool, as a suffix of its
 * grant key: undefined when it covers the whole tool, as for any other tool,
 * and an empty string when the request cannot be granted at all. Allowing a
 * chat to message or stop one chat must not reach every other chat.
 */
export function sessionsGrantScope(
  serverName: string,
  toolName: string,
  input: Record<string, unknown>,
): string | undefined {
  switch (sessionsTool(serverName, toolName)) {
    case 'pr_watch_status':
    case 'pr_watch_set':
    case 'session_send':
    case 'session_stop':
      return typeof input.sessionId === 'string' ? input.sessionId : '';
    // Each new set of instructions is one to agree to.
    case 'teammate_save':
      return '';
    case 'run_on':
      return typeof input.pc === 'string' && input.pc.trim()
        ? input.pc.trim().toLowerCase()
        : 'default';
    // Allowing a pin must not allow an archive.
    case 'session_mark':
      return typeof input.sessionId === 'string' && typeof input.mark === 'string'
        ? `${input.sessionId}:${input.mark}`
        : '';
    default:
      return undefined;
  }
}

/** The bare tool name when this is one of DROIDEX's session tools, or an empty string. */
function sessionsTool(serverName: string, toolName: string): string {
  const split = splitNamespacedTool(toolName.trim(), serverName);
  if (normalizeMcpServerName(serverName || split.serverName) !== SESSIONS_MCP_SERVER_NAME)
    return '';
  const tool = split.toolName.trim().toLowerCase();
  return TOOL_TITLES.has(tool) ? tool : '';
}
