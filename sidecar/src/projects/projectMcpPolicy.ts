import { normalizeMcpServerName, splitNamespacedTool } from '../automations/permissionPolicy.js';

export const PROJECT_MCP_SERVER_NAME = 'droidex-project';

export type ProjectRole = { projectId: string } & (
  | { role: 'lead'; taskId?: never }
  | { role: 'worker'; taskId: string; workerId: string }
  | { role: 'rescue'; taskId: string }
);

export const LEAD_TOOL_NAMES = [
  'library_search',
  'start_agent',
  'resolve_task',
  'route',
  'check_limits',
  'message_agent',
  'answer_agent',
  'interrupt_agent',
  'list_agents',
  'read_handoff',
  'update_plan',
  'remember',
  'pr_status',
  'pr_watch_set',
  'pr_watch_status',
  'set_wake',
  'ask_user',
  'close_question',
  'notify_user',
  'rescue',
  'move_task',
] as const;

export const WORKER_TOOL_NAMES = [
  'library_add',
  'pr_watch_set',
  'pr_watch_status',
  'report',
  'ask',
  'read_team',
  'write_note',
  'request_gate',
] as const;

export const RESCUE_TOOL_NAMES = ['read_transcript', 'report'] as const;

/** What a role other than the lead reads about its own Project tools. */
export const PROJECT_ROLE_DESCRIPTIONS: Partial<Record<ProjectRole['role'], string>> = {
  worker:
    'DROIDEX Project: report your work, ask the lead, read the team and leave it notes, save files to the Library, watch your pull request and ask for approval of a step.',
  rescue: "DROIDEX Project: read the paused worker's transcript and report the handoff.",
};

export function shouldAutoApproveProjectTool(
  serverName: string,
  toolName: string,
  role: ProjectRole['role'] | undefined,
): boolean {
  const split = splitNamespacedTool(toolName.trim(), serverName);
  if (normalizeMcpServerName(serverName || split.serverName) !== PROJECT_MCP_SERVER_NAME)
    return false;
  if (split.serverName && normalizeMcpServerName(split.serverName) !== PROJECT_MCP_SERVER_NAME)
    return false;
  if (role === 'worker') return WORKER_TOOL_NAMES.some((name) => name === split.toolName);
  if (role === 'rescue') return RESCUE_TOOL_NAMES.some((name) => name === split.toolName);
  return role === 'lead' && LEAD_TOOL_NAMES.some((name) => name === split.toolName);
}

export function projectToolRefusal(caller: ProjectRole, toolName: string): string {
  if (caller.role !== 'lead' && LEAD_TOOL_NAMES.some((name) => name === toolName))
    return `${toolName} is a lead tool; this session is the ${caller.role} on ${caller.taskId}.`;
  if (caller.role === 'lead' && WORKER_TOOL_NAMES.some((name) => name === toolName))
    return `${toolName} is a worker tool; this session is the lead.`;
  return `Unknown Project tool "${toolName}".`;
}
