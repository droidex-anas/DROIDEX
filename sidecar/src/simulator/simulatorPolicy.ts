import { normalizeMcpServerName } from '../automations/permissionPolicy.js';

export const SIMULATOR_MCP_SERVER_NAME = 'droidex-simulator';
export const SIMULATOR_TOOL = 'simulator';
export const SIMULATOR_RUN_TOOL = 'simulator_run';
/** Marks the cards the tools raise themselves. */
export const SIMULATOR_CONFIRMATION = 'simulator';

/** The tools hold themselves to the user's rule in every mode, so the harness must not ask too. */
export function shouldAutoApproveSimulator(serverName: string, toolName: string): boolean {
  return (
    normalizeMcpServerName(serverName) === SIMULATOR_MCP_SERVER_NAME &&
    (toolName === SIMULATOR_TOOL || toolName === SIMULATOR_RUN_TOOL)
  );
}
