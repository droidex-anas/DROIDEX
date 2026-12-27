import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HARNESSES } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import { resolveHarnessCli } from '../../Environment.js';
import { harnessNames } from '../harnessNames.js';

const exec = promisify(execFile);

/** What `mcp list --json` prints, or undefined when the harness is not installed. */
export async function harnessMcpList(
  provider: 'copilot' | 'grok',
  cwd: string | undefined,
  signal: AbortSignal,
): Promise<{ list: unknown } | undefined> {
  const executable = resolveHarnessCli(HARNESSES[provider].cli);
  if (!executable) return undefined;
  try {
    const { stdout } = await exec(executable, ['mcp', 'list', '--json'], {
      cwd,
      env: childEnv(),
      signal,
      timeout: 20_000,
    });
    return { list: JSON.parse(stdout) as unknown };
  } catch {
    // What the harness printed can include a line of credentials.
    throw new Error(`Could not read the MCP servers of ${harnessNames[provider]}.`);
  }
}
