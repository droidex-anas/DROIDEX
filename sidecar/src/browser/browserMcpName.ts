import { normalizeMcpServerName } from '../automations/permissionPolicy.js';

export const BROWSER_MCP_SERVER_NAME = 'droidex-browser';

/** Full access covers the browser on every harness; the page's own consents still ask. */
export function shouldAutoApproveBrowserTool(serverName: string, autonomy: string): boolean {
  return autonomy === 'high' && normalizeMcpServerName(serverName) === BROWSER_MCP_SERVER_NAME;
}
