import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { HARNESSES } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import { windowsLocalAppData } from '../../droidexPaths.js';
import { isExecutable, resolveCliExecutable, resolveOnPathSync } from '../../Environment.js';

// The ChatGPT desktop app ships its own Codex CLI and keeps it current. It is
// the last resort, so a CLI the user installed always wins over it.
const CHATGPT_BUNDLED_CLIS = ['/Applications', join(homedir(), 'Applications')].map((folder) =>
  join(folder, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'bin', 'codex'),
);

export function resolveCodexPath(): string | undefined {
  const { command, pathEnv } = HARNESSES.codex.cli;
  const find = (canRun: (path: string) => boolean) =>
    resolveCliExecutable(command, pathEnv, {
      // Where Codex's own Windows installer puts it.
      afterLocalBin:
        process.platform === 'win32'
          ? [join(windowsLocalAppData(), 'Programs', 'OpenAI', 'Codex', 'bin', command)]
          : [],
      after: CHATGPT_BUNDLED_CLIS,
      canRun,
    });
  // With no complete install, the incomplete one still says how to repair it.
  return find(isCompleteInstall) ?? find(isExecutable);
}

// npm can leave the shim behind without the native binary, which it installs separately.
function isCompleteInstall(path: string): boolean {
  if (!isExecutable(path)) return false;
  const isNpmShim = realpathSync(path).endsWith(join('@openai', 'codex', 'bin', 'codex.js'));
  return !isNpmShim || nativeCodexBinary(path) !== undefined;
}

// The npm package's JavaScript shim only picks the native binary for this
// platform and hands off to it. The Node runtime on PATH, which owns the
// installation, runs the shim when there is one; without it, DROIDEX picks the
// binary itself, as the shim would.
export function wrapCodexInvocation(
  executable: string,
  args: string[],
): { execPath: string; execArgs: string[]; env: Record<string, string> } {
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
