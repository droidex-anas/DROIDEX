import { classifyGatePrompt } from '../projects/gateNet.js';
import type { ConnectorTool } from './connectorsFile.js';

/** Marks the cards a connector raises itself, before it changes anything in a service. */
export const CONNECTOR_CONFIRMATION = 'connector_write';

/**
 * What a call needs from the user, whatever the harness and its autonomy. The service
 * says which tools only read; one it does not vouch for, or whose name says otherwise,
 * asks. What sends, deletes or spends asks every time.
 */
export function connectorAsks({
  name,
  remoteName,
  readOnly,
  destructive,
}: Pick<ConnectorTool, 'name' | 'remoteName' | 'readOnly' | 'destructive'>):
  | 'never'
  | 'until-allowed'
  | 'always' {
  const { kind } = classifyGatePrompt(
    { toolKind: 'mcp', mcpTool: remoteName || name },
    { worktree: '' },
  );
  if (destructive === true || kind !== 'none') return 'always';
  return readOnly === true ? 'never' : 'until-allowed';
}
