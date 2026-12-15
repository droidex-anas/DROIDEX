// "mcp" as its own word: @playwright/mcp, context7-mcp, mcp-server-git.
const MCP_NAME = /(?:^|[\s/@_-])mcp(?:[\s/@_.-]|$)/i;

// Whether a command starts an MCP server. A shell or a sandbox that runs one
// names it only after its own flags, so only the program and its first two
// arguments count.
export function startsMcpServer(command: string): boolean {
  return MCP_NAME.test(command.trim().split(/\s+/, 3).join(' '));
}
