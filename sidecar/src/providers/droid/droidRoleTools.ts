import type { FactorySession } from '../../DroidRuntime.js';
import { PROJECT_MCP_SERVER_NAME, type ProjectRole } from '../../projects/projectMcpPolicy.js';

/** Whether a role has built-in tools removed, which no later tool policy may give back. */
export const isToolLimited = (role: ProjectRole['role'] | undefined): role is 'lead' | 'rescue' =>
  role === 'lead' || role === 'rescue';

// A Project lead works only through its Project tools, and a rescue agent
// keeps only the built-in tools that read. The built-in set differs by Droid
// version and model, so it is read from the session. ToolSearch cannot be
// disabled; with nothing else left it finds nothing.
//
// The Project tools are also kept by name: on a slow resume Droid has listed
// them without source `mcp`, and disabling them leaves the lead with only
// ToolSearch.
export async function limitToRole(
  session: FactorySession,
  role: ProjectRole['role'] | undefined,
): Promise<void> {
  if (!isToolLimited(role)) return;
  const tools = await session.listTools();
  const kept = (tool: (typeof tools)[number]) =>
    tool.source === 'mcp' ||
    tool.id.startsWith(`${PROJECT_MCP_SERVER_NAME}__`) ||
    (role === 'rescue' && tool.category === 'read');
  await session.updateSettings({
    disabledToolIds: tools.filter((tool) => !kept(tool)).map((tool) => tool.id),
  });
}
