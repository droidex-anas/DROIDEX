import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { isExecutable, resolveOnPathSync } from '../Environment.js';

export interface JavaScriptInvocation {
  execPath: string;
  execArgs: string[];
  env: Record<string, string>;
  windowsVerbatimArguments?: boolean;
}

// JavaScript shims need a Node runtime even when a desktop app was launched
// with a sparse PATH. Prefer the runtime installed beside the shim, then PATH;
// the app binary is never a substitute Node runtime.
export function wrapJavaScriptLauncher(
  executable: string,
  args: string[],
  env: Record<string, string>,
): JavaScriptInvocation {
  if (!isJavaScriptLauncher(executable)) return { execPath: executable, execArgs: args, env };
  const sibling = join(dirname(executable), process.platform === 'win32' ? 'node.exe' : 'node');
  const node = isExecutable(sibling) ? sibling : resolveOnPathSync('node', env.PATH);
  if (node) return { execPath: resolve(node), execArgs: [executable, ...args], env };
  throw new Error(
    `The JavaScript CLI at ${executable} needs Node.js on PATH. Install Node.js or the harness's native CLI.`,
  );
}

function isJavaScriptLauncher(executable: string): boolean {
  try {
    return /\.[cm]?js$/i.test(realpathSync(executable));
  } catch {
    return false;
  }
}
