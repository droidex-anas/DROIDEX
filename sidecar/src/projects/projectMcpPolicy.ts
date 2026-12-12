import { normalizeMcpServerName, splitNamespacedTool } from '../automations/permissionPolicy.js';

export const PROJECT_MCP_SERVER_NAME = 'droidex-project';

export type ProjectRole = { projectId: string } & (
  | { role: 'lead'; taskId?: never }
  | { role: 'worker' | 'rescue'; taskId: string }
);

export const LEAD_TOOL_NAMES = [
  'start_agent',
  'message_agent',
  'answer_agent',
  'interrupt_agent',
  'list_agents',
  'update_plan',
  'remember',
  'pr_status',
  'set_wake',
  'ask_user',
  'notify_user',
] as const;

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
  return role === 'lead' && LEAD_TOOL_NAMES.some((name) => name === split.toolName);
}

export function projectToolRefusal(caller: ProjectRole, toolName: string): string {
  if (caller.role !== 'lead' && LEAD_TOOL_NAMES.some((name) => name === toolName))
    return `${toolName} is a lead tool; this session is the ${caller.role} on ${caller.taskId}.`;
  return `Unknown Project tool "${toolName}".`;
}
