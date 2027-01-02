import { objectValue } from '../values.js';

export type AutomationPermissionAutonomy = 'off' | 'low' | 'medium' | 'high' | 'bypass';

/** The single MCP server name DROIDEX registers for automation tools. */
export const AUTOMATION_MCP_SERVER_NAME = 'droidex-automations';
export const AUTOMATION_RUN_CLIENT_REF_PREFIX = 'automation:';

/** Run chats must not receive automation tools on create (`automation:`) or resume. */
export function shouldAttachAutomationMcp(
  clientRef: string | undefined,
  isRunSession: boolean,
): boolean {
  return !clientRef?.startsWith(AUTOMATION_RUN_CLIENT_REF_PREFIX) && !isRunSession;
}

// The registration guard and this policy must agree on what counts as the
// automation server, otherwise a configured server differing only by case or
// separator could register alongside it and inherit its trust.
export function normalizeMcpServerName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-');
}

const TOOL_TITLES: Record<string, string> = {
  automation_propose: 'Prepare DROIDEX automation',
  automation_list: 'View DROIDEX automations',
  automation_create: 'Create DROIDEX automation',
  automation_update: 'Update DROIDEX automation',
  automation_set_enabled: 'Pause or resume DROIDEX automation',
  automation_run_now: 'Run DROIDEX automation',
  automation_delete: 'Delete DROIDEX automation',
};

const AUTOMATION_TOOLS = new Set(Object.keys(TOOL_TITLES));

const ALWAYS_SAFE = new Set(['automation_propose', 'automation_list']);

const HIGH_AUTONOMY_SAFE = new Set([
  'automation_create',
  'automation_update',
  'automation_set_enabled',
  'automation_run_now',
]);

export function automationToolDisplayTitle(serverName: string, toolName: string): string | null {
  if (!isAutomationServer(serverName)) return null;
  const tool = automationToolName(toolName, serverName);
  return tool ? TOOL_TITLES[tool] : null;
}

export function shouldAutoApproveAutomationTool(
  serverName: string,
  toolName: string,
  autonomy: AutomationPermissionAutonomy | undefined,
  unattended = false,
  input?: unknown,
): boolean {
  if (!isAutomationServer(serverName)) return false;
  const tool = automationToolName(toolName, serverName);
  if (!tool) return false;
  if (ALWAYS_SAFE.has(tool)) return true;
  if (unattended) return false;
  if (
    autonomy !== 'bypass' &&
    objectValue(input)?.autonomy === 'bypass' &&
    (tool === 'automation_create' || tool === 'automation_update')
  )
    return false;
  return (autonomy === 'high' || autonomy === 'bypass') && HIGH_AUTONOMY_SAFE.has(tool);
}

export function isAutomationMutationTool(serverName: string, toolName: string): boolean {
  if (!isAutomationServer(serverName)) return false;
  const tool = automationToolName(toolName, serverName);
  return Boolean(tool) && !ALWAYS_SAFE.has(tool);
}

interface McpToolTarget {
  input?: unknown;
  serverName: string;
  toolName: string;
}

export function permissionTarget(target: McpToolTarget, input: unknown): McpToolTarget {
  // These only use input to allow some teammate calls below High, so omitting
  // an absent input keeps ACP judging them the same at High.
  if (['session_start', 'session_send', 'teammate_save'].includes(target.toolName))
    return input !== undefined ? { ...target, input } : target;
  return target.toolName === 'run_on' ||
    target.toolName === 'pr_watch_set' ||
    target.toolName === 'pr_watch_status' ||
    isAutomationMutationTool(target.serverName, target.toolName)
    ? { ...target, input }
    : target;
}

/**
 * The server and tool of every tool a Droid permission request covers, or none
 * when any of them is not an MCP tool: a request that bundles a command or an
 * edit with an MCP call must never be approved on the MCP tool's behalf.
 */
export function mcpPermissionTargets(params: unknown): McpToolTarget[] {
  const targets: McpToolTarget[] = [];
  for (const toolUse of effectivePermissionToolUses(params)) {
    const target = mcpToolTarget(toolUse);
    if (!target) return [];
    const input = objectValue(toolUse.toolUse)?.input;
    targets.push(permissionTarget(target, input));
  }
  return targets;
}

// A native script permission bundles the calls its script will make. For
// policy and display each call is the tool being permitted; the script wrapper
// itself is never the trusted action.
export function effectivePermissionToolUses(params: unknown): Record<string, unknown>[] {
  const raw = objectValue(params);
  const toolUses: unknown[] = raw && Array.isArray(raw.toolUses) ? raw.toolUses : [];
  return toolUses.flatMap((toolUse) => {
    const use = objectValue(toolUse) ?? {};
    const details = objectValue(use.details) ?? {};
    if (stringValue(details.type) !== 'script' || !Array.isArray(details.calls)) return [use];
    return details.calls.map((call) => {
      const entry = objectValue(call) ?? {};
      return {
        details: objectValue(entry.confirmation) ?? {},
        toolUse: { input: objectValue(entry.toolInput) ?? {} },
        scriptToolName: entry.toolName,
      };
    });
  });
}

function mcpToolTarget(toolUse: unknown): McpToolTarget | null {
  const details = objectValue(objectValue(toolUse)?.details) ?? {};
  if (stringValue(details.type) !== 'mcp_tool') return null;
  const rawToolName = stringValue(details.toolName);
  const explicitServerName = stringValue(details.serverName);
  const split = splitNamespacedTool(rawToolName, explicitServerName);
  if (
    explicitServerName &&
    split.serverName &&
    normalizeMcpServerName(explicitServerName) !== normalizeMcpServerName(split.serverName)
  ) {
    return null;
  }
  const serverName = explicitServerName || split.serverName;
  const toolName = split.toolName;
  return toolName ? { serverName, toolName } : null;
}

/**
 * The canonical automation tool name for a possibly namespaced tool name, or an
 * empty string when the value is not one of the automation tools.
 */
function automationToolName(value: string, serverName = ''): string {
  const tool = splitNamespacedTool(value.trim(), serverName).toolName.trim().toLowerCase();
  return AUTOMATION_TOOLS.has(tool) ? tool : '';
}

function isAutomationServer(serverName: string): boolean {
  return normalizeMcpServerName(serverName) === AUTOMATION_MCP_SERVER_NAME;
}

/**
 * Splits `mcp__server__tool` / `server___tool` into its two halves, and Droid's
 * `server__tool`, the name of a tool it loaded on demand, when the server is known.
 */
export function splitNamespacedTool(
  value: string,
  knownServer = '',
): { serverName: string; toolName: string } {
  if (value.includes('___')) {
    const marker = value.indexOf('___');
    return { serverName: value.slice(0, marker), toolName: value.slice(marker + 3) };
  }
  const mcpMatch = /^mcp__([^_].*?)__([^_].*)$/i.exec(value);
  if (mcpMatch) {
    const [, serverName, toolName] = mcpMatch;
    return { serverName, toolName };
  }
  const loaded = value.indexOf('__');
  if (
    knownServer &&
    loaded > 0 &&
    normalizeMcpServerName(value.slice(0, loaded)) === normalizeMcpServerName(knownServer)
  )
    return { serverName: value.slice(0, loaded), toolName: value.slice(loaded + 2) };
  return { serverName: '', toolName: value };
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
