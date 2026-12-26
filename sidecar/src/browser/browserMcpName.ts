import { normalizeMcpServerName } from '../automations/permissionPolicy.js';

export const BROWSER_MCP_SERVER_NAME = 'droidex-browser';
export const FILL_LOGIN_TOOL = 'browser_fill_login';

/**
 * Full access covers the browser on every harness; the page's own consents
 * still ask. A sign-in asks the user on its own card at any autonomy, so a
 * second prompt in front of it adds nothing.
 */
export function shouldAutoApproveBrowserTool(
  serverName: string,
  toolName: string,
  autonomy: string,
): boolean {
  if (normalizeMcpServerName(serverName) !== BROWSER_MCP_SERVER_NAME) return false;
  return autonomy === 'high' || autonomy === 'bypass' || toolName === FILL_LOGIN_TOOL;
}
