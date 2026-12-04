import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { childEnv } from '../../childEnv.js';
import { isExecutable, resolveOnPathSync, windowsNodeShimInvocation } from '../../Environment.js';
import { windowsCmdInvocation } from '../../windowsCmd.js';

// Mirrors the Droid and Claude CLI resolution order (Environment.ts): an
// explicit override first, then the locations the installers use, then PATH.
const CLI_CANDIDATES = [
  join(homedir(), '.local', 'bin', 'codex'),
  '/opt/homebrew/bin/codex',
  '/usr/local/bin/codex',
];

// The ChatGPT desktop app ships its own Codex CLI and keeps it current. It is
// the last resort, so a CLI the user installed always wins over it.
const CHATGPT_BUNDLED_CLIS = ['/Applications', join(homedir(), 'Applications')].map((folder) =>
  join(folder, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
);

export function resolveCodexPath(): string | undefined {
  const override = process.env.CODEX_PATH;
  if (override && isExecutable(override)) return override;
  return (
    CLI_CANDIDATES.find((candidate) => isExecutable(candidate)) ??
    resolveOnPathSync('codex') ??
    CHATGPT_BUNDLED_CLIS.find((candidate) => isExecutable(candidate))
  );
}

// JavaScript shims need the Node runtime that owns their installation when one
// is on PATH: the shim chooses a native dependency from process.arch. The
// embedded runtime is the fallback for a desktop PATH with no node; its wrapper
// removes the Electron-only switch before the shim hands off.
export function wrapCodexInvocation(
  executable: string,
  args: string[],
): {
  execPath: string;
  execArgs: string[];
  env: Record<string, string>;
  windowsVerbatimArguments?: true;
} {
  const env = childEnv();
  const nodeShim = windowsNodeShimInvocation(executable, args);
  if (nodeShim) return { ...nodeShim, env };
  if (/\.(?:cmd|bat)$/i.test(executable)) {
    const invocation = windowsCmdInvocation(executable, args);
    return {
      execPath: invocation.command,
      execArgs: invocation.args,
      env,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    };
  }
  if (!isJavaScriptLauncher(executable)) return { execPath: executable, execArgs: args, env };
  const node = resolveOnPathSync('node');
  if (node) return { execPath: resolve(node), execArgs: [executable, ...args], env };
  return {
    execPath: process.execPath,
    execArgs: ['--input-type=module', '--eval', NODE_LAUNCHER, executable, ...args],
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
  };
}

const NODE_LAUNCHER = `
import { pathToFileURL } from 'node:url';
delete process.env.ELECTRON_RUN_AS_NODE;
await import(pathToFileURL(process.argv[1]).href);
`;

function isJavaScriptLauncher(executable: string): boolean {
  try {
    return /\.[cm]?js$/i.test(realpathSync(executable));
  } catch {
    return false;
  }
}
