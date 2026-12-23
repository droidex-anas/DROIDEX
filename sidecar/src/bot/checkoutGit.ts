import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { canonicalPath } from '../filesystemPaths.js';
import { canonicalRemoteRepo } from '../pullRequests/prRepo.js';

const execFileAsync = promisify(execFile);

const STRIPPED_GIT_ENV_VARS = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'GIT_EXEC_PATH',
  'GIT_TEMPLATE_DIR',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_CEILING_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
]);

/** Clean process env for verifying git worktree/remote identity without ambient GIT_* overrides. */
export function controlledGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !STRIPPED_GIT_ENV_VARS.has(key)) env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_ALLOW_PROTOCOL = 'https:ssh';
  return env;
}

export async function runControlledGit(
  cwd: string,
  args: string[],
  maxBuffer?: number,
): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
      timeout: 5_000,
      env: controlledGitEnv(),
      ...(maxBuffer !== undefined && { maxBuffer }),
    });
    return stdout;
  } catch {
    return undefined;
  }
}

/**
 * Reads the checkout at `cwd` alone, so one that is gone never answers for the
 * folder around it, and without the locks or watcher the user's own Git uses.
 */
export function readCheckoutGit(
  cwd: string,
  args: string[],
  maxBuffer?: number,
): Promise<string | undefined> {
  const pinned = ['--git-dir=.git', '--work-tree=.'];
  const quiet = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
  return runControlledGit(cwd, [...pinned, ...quiet, ...args], maxBuffer);
}

function canonicalSingleRepo(output: string | undefined): string | undefined {
  if (!output) return undefined;
  const urls = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (urls.length === 0) return undefined;
  const repos = new Set<string>();
  for (const url of urls) {
    const canonical = canonicalRemoteRepo(url);
    if (!canonical) return undefined;
    repos.add(canonical);
  }
  return repos.size === 1 ? [...repos][0] : undefined;
}

/**
 * Canonical `host/owner/repo` of a worktree's origin, or undefined when its fetch
 * and push URLs (pushurl and insteadOf rewrites included) do not name one
 * repository, or `expectedRoot`'s do not name the same.
 */
export async function readControlledWorktreeRepo(
  cwd: string,
  expectedRoot?: string,
): Promise<string | undefined> {
  const topLevel = (await runControlledGit(cwd, ['rev-parse', '--show-toplevel']))?.trim();
  if (!topLevel || canonicalPath(topLevel) !== canonicalPath(cwd)) return undefined;
  const repos = await Promise.all(
    [cwd, ...(expectedRoot === undefined ? [] : [expectedRoot])].flatMap((dir) =>
      [[], ['--push']].map(async (side) =>
        canonicalSingleRepo(
          await runControlledGit(dir, ['remote', 'get-url', '--all', ...side, 'origin']),
        ),
      ),
    ),
  );
  return repos.every((repo) => repo === repos[0]) ? repos[0] : undefined;
}
