import { normalizeMcpServerName } from '../automations/permissionPolicy.js';

export const COMPUTER_USE_MCP_SERVER_NAME = 'droidex-computer';
export const COMPUTER_USE_TOOL = 'computer_use';
/** Marks the cards the tool raises itself, for an app above its level. */
export const COMPUTER_USE_CONFIRMATION = 'computer_use';

/** The tool asks per app itself, so the harness must not ask for the same call. */
export function shouldAutoApproveComputerUse(serverName: string, toolName: string): boolean {
  return (
    normalizeMcpServerName(serverName) === COMPUTER_USE_MCP_SERVER_NAME &&
    toolName === COMPUTER_USE_TOOL
  );
}
