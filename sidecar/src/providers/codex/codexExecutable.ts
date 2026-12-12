import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { childEnv } from '../../childEnv.js';
import type { JavaScriptInvocation } from '../../processes/javaScriptLauncher.js';
import { isExecutable, resolveOnPathSync } from '../../Environment.js';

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

// The npm package's JavaScript shim only picks the native binary for this
// platform and hands off to it. The Node runtime on PATH, which owns the
// installation, runs the shim when there is one; without it, DROIDEX picks the
// binary itself, as the shim would.
export function wrapCodexInvocation(executable: string, args: string[]): JavaScriptInvocation {
  const env = childEnv();
  if (!isJavaScriptLauncher(executable)) return { execPath: executable, execArgs: args, env };
  const node = resolveOnPathSync('node');
  if (node) return { execPath: resolve(node), execArgs: [executable, ...args], env };
  const binary = nativeCodexBinary(executable);
  if (!binary)
    throw new Error(
      `Codex at ${executable} needs Node.js, and there is no node on PATH. Install Node.js or the native Codex CLI.`,
    );
  return { execPath: binary, execArgs: args, env };
}

const NATIVE_TARGETS: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'win32-x64': 'x86_64-pc-windows-msvc',
};

// The binary ships in the optional dependency @openai/codex-<platform>-<arch>,
// resolved from the shim as the shim resolves it, or else in the package's own
// vendor folder.
function nativeCodexBinary(launcher: string): string | undefined {
  const platform = `${process.platform}-${process.arch}`;
  const target = NATIVE_TARGETS[platform];
  if (!target) return undefined;
  const shim = realpathSync(launcher);
  let packageRoot: string;
  try {
    packageRoot = dirname(createRequire(shim).resolve(`@openai/codex-${platform}/package.json`));
  } catch {
    packageRoot = join(dirname(shim), '..');
  }
  const binary = join(
    packageRoot,
    'vendor',
    target,
    'bin',
    process.platform === 'win32' ? 'codex.exe' : 'codex',
  );
  return isExecutable(binary) ? binary : undefined;
}

function isJavaScriptLauncher(executable: string): boolean {
  try {
    return /\.[cm]?js$/i.test(realpathSync(executable));
  } catch {
    return false;
  }
}
