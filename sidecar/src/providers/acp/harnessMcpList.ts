import { harnessJson } from './harnessJson.js';

/** What `mcp list --json` prints, or undefined when the harness is not installed. */
export async function harnessMcpList(
  provider: 'copilot' | 'grok',
  cwd: string | undefined,
  signal: AbortSignal,
): Promise<{ list: unknown } | undefined> {
  const answer = await harnessJson(provider, ['mcp', 'list', '--json'], 'MCP servers', {
    cwd,
    signal,
  });
  return answer && { list: answer.json };
}
