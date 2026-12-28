import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HARNESSES, type HarnessCliProvider } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import { streamingInvocation } from '../../CliInstaller.js';
import { resolveHarnessCli } from '../../Environment.js';
import { harnessNames } from '../harnessNames.js';

const exec = promisify(execFile);

/** How to start a command of the harness, or undefined when it is not installed. */
export function harnessInvocation(provider: HarnessCliProvider, args: string[]) {
  const command = resolveHarnessCli(HARNESSES[provider].cli);
  // On Windows a CLI from npm is a script, which only its shell starts.
  return command && streamingInvocation({ command, args });
}

/** What a command of the harness prints as JSON, or undefined when it is not installed. */
export async function harnessJson(
  provider: HarnessCliProvider,
  args: string[],
  subject: string,
  { cwd, signal }: { cwd?: string | undefined; signal: AbortSignal },
): Promise<{ json: unknown } | undefined> {
  const invocation = harnessInvocation(provider, args);
  if (!invocation) return undefined;
  try {
    const { stdout } = await exec(invocation.command, invocation.args, {
      cwd,
      env: childEnv(),
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      signal,
      timeout: 20_000,
    });
    return { json: JSON.parse(stdout) as unknown };
  } catch {
    // What the harness printed can include a line of credentials.
    throw new Error(`Could not read the ${subject} of ${harnessNames[provider]}.`);
  }
}
