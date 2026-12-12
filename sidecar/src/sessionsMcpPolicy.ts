import { normalizeMcpServerName, splitNamespacedTool } from './automations/permissionPolicy.js';

/** The single MCP server name DROIDEX registers for its session tools. */
export const SESSIONS_MCP_SERVER_NAME = 'droidex-sessions';

const TOOL_TITLES = new Map([
  ['thread_spawn', 'Start a DROIDEX chat'],
  ['thread_answer', 'Answer a DROIDEX thread'],
  ['thread_approve', 'Decide a DROIDEX thread approval'],
  ['project_guide', 'Read the DROIDEX project guide'],
  ['project_read', 'Read the DROIDEX project'],
  ['project_pause', 'Hold the DROIDEX project'],
  ['project_resume', 'Resume the DROIDEX project'],
  ['thread_send', 'Message a DROIDEX thread'],
  ['thread_read', 'Read a DROIDEX thread'],
  ['thread_list', 'List DROIDEX threads'],
  ['todo_add', 'Add a DROIDEX project follow-up'],
  ['todo_done', 'Finish a DROIDEX project follow-up'],
  ['note_add', 'Add a DROIDEX team note'],
  ['note_remove', 'Remove a DROIDEX team note'],
  ['memory_add', 'Add to DROIDEX workspace memory'],
  ['memory_remove', 'Remove from DROIDEX workspace memory'],
  ['thread_configure', 'Adjust a DROIDEX thread'],
  ['thread_stop', 'Stop a DROIDEX thread'],
  ['project_brief', 'Set the DROIDEX project brief'],
  ['project_done', 'Mark the DROIDEX project done'],
  ['factory_usage', 'Read Factory account usage'],
  ['session_list', 'List DROIDEX chats'],
  ['session_read', 'Read a DROIDEX chat'],
  ['session_send', 'Message a DROIDEX chat'],
  ['session_stop', 'Stop a DROIDEX chat'],
  ['session_mark', 'Mark DROIDEX chats'],
  ['secret_request', 'Ask for a secret'],
  ['secret_run', 'Run a command with a secret'],
  ['secret_list', 'List saved secrets'],
]);

// Reading and steering this chat's own threads only moves text between
// conversations DROIDEX already owns, and none of it can put a thread past the
// autonomy of the chat that started it. Marking the project done changes only
// what Projects shows, and new work reopens it. Notes and memory are short
// lists in files DROIDEX owns. Reading the sidebar or the accounts' usage
// changes nothing.
// Starting a chat spends real work under its own autonomy, and messaging,
// stopping or moving a chat the user follows acts on their work, so those ask
// unless this chat runs at High. secret_run and secret_request raise DROIDEX's
// own card when they need the user, which no autonomy level skips, so a second
// prompt in front of it adds nothing; secret_list returns names, never values.
const ALWAYS_ALLOWED = new Set([
  'thread_answer',
  'thread_approve',
  'project_guide',
  'project_read',
  'project_pause',
  'project_resume',
  'thread_send',
  'thread_read',
  'thread_list',
  'todo_add',
  'todo_done',
  'note_add',
  'note_remove',
  'memory_add',
  'memory_remove',
  'thread_configure',
  'thread_stop',
  'project_brief',
  'project_done',
  'factory_usage',
  'session_list',
  'session_read',
  'secret_request',
  'secret_run',
  'secret_list',
]);

/** Human approval text for DROIDEX tools; task context stays out of the card. */
export function sessionsToolDisplay(
  serverName: string,
  toolName: string,
  input: Record<string, unknown>,
): { title: string; detail: string } | null {
  const name = sessionsTool(serverName, toolName);
  const title = TOOL_TITLES.get(name);
  if (!title) return null;
  const firstLine = (key: string) =>
    typeof input[key] === 'string' ? input[key].trim().split(/\r?\n/, 1)[0].slice(0, 200) : '';
  if (name === 'thread_spawn') {
    const kind = input.reportBack === false ? 'chat' : 'thread';
    const task = firstLine('title');
    return {
      title: task ? `Start ${kind} "${task}"` : `Start a DROIDEX ${kind}`,
      detail: firstLine('prompt'),
    };
  }
  if (name === 'project_brief') {
    return { title, detail: [firstLine('title'), firstLine('brief')].filter(Boolean).join(' · ') };
  }
  const detail =
    firstLine('text') ||
    firstLine('outcome') ||
    firstLine('note') ||
    firstLine('threadId') ||
    firstLine('sessionId') ||
    firstLine('id');
  return { title, detail };
}

export function shouldAutoApproveSessionsTool(
  serverName: string,
  toolName: string,
  autonomy: string | undefined,
  unattended = false,
): boolean {
  const tool = sessionsTool(serverName, toolName);
  if (!tool) return false;
  if (ALWAYS_ALLOWED.has(tool)) return true;
  if (unattended) return false;
  return autonomy === 'high';
}

/**
 * How far one "Always allow" reaches for a session tool, as a suffix of its
 * grant key: undefined when it covers the whole tool, as for any other tool,
 * and an empty string when the request cannot be granted at all. Allowing a
 * chat to start threads must not also let it start sidebar chats, allowing it
 * to message or stop one chat must not reach every other chat, and a mark is
 * allowed only for the exact chats it named.
 */
export function sessionsGrantScope(
  serverName: string,
  toolName: string,
  input: Record<string, unknown>,
): string | undefined {
  switch (sessionsTool(serverName, toolName)) {
    case 'thread_spawn':
      if (input.reportBack === true) return 'thread';
      if (input.reportBack === false) return 'chat';
      return '';
    case 'session_send':
    case 'session_stop':
      return typeof input.sessionId === 'string' ? input.sessionId : '';
    case 'session_mark': {
      const ids: unknown = input.sessionIds;
      if (typeof input.mark !== 'string' || !Array.isArray(ids) || !ids.length) return '';
      if (!ids.every((id): id is string => typeof id === 'string')) return '';
      return `${input.mark}:${[...new Set(ids)].sort().join(',')}`;
    }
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
