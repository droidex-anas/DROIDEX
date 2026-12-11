import { normalizeMcpServerName } from '../automations/permissionPolicy.js';

export const LIBRARY_MCP_SERVER_NAME = 'droidex-library';

const LIBRARY_MCP_TOOLS = [
  'memory_search',
  'memory_get',
  'memory_note',
  'memory_remember',
  'memory_update',
  'memory_retire',
  'artifact_save',
  'artifact_search',
  'artifact_read',
] as const;

const KNOWN_TOOLS = new Set<string>(LIBRARY_MCP_TOOLS);

/**
 * Library tools act only on DROIDEX's own local SQLite store and artifact
 * archive. Memory writes are reversible from the Library and personal reads are logged.
 */
export function shouldAutoApproveLibraryTool(serverName: string, toolName: string): boolean {
  return (
    normalizeMcpServerName(serverName) === LIBRARY_MCP_SERVER_NAME && KNOWN_TOOLS.has(toolName)
  );
}

export function libraryToolDisplay(
  serverName: string,
  toolName: string,
): { title: string; detail: string } | undefined {
  if (normalizeMcpServerName(serverName) !== LIBRARY_MCP_SERVER_NAME) return undefined;
  switch (toolName) {
    case 'memory_search':
      return { title: 'Search Library memory', detail: 'Search shared memory entries' };
    case 'memory_get':
      return { title: 'Read Library memory', detail: 'Read a memory entry by id' };
    case 'memory_note':
      return { title: 'Record Library fact', detail: 'Save a verified fact with evidence' };
    case 'memory_remember':
      return { title: 'Save Library memory', detail: 'Save a standing rule or memory' };
    case 'memory_update':
      return { title: 'Update Library memory', detail: 'Correct a memory entry' };
    case 'memory_retire':
      return { title: 'Retire Library memory', detail: 'Take a memory entry out of use' };
    case 'artifact_save':
      return { title: 'Save Library artifact', detail: 'Save or version a deliverable' };
    case 'artifact_search':
      return { title: 'Search Library artifacts', detail: 'Search saved artifacts' };
    case 'artifact_read':
      return { title: 'Read Library artifact', detail: 'Read a saved artifact' };
    default:
      return undefined;
  }
}
