import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { ProviderKind } from '@droidex/protocol';
import {
  classifyApproval,
  requestsSandboxAccess,
  singleShellCommand,
  worktreeGateContext,
} from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { canonicalPrRepo, canonicalRemoteRepo } from '../pullRequests/prRepo.js';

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

const UNSAFE_EXTRA_GIT_ENV_VARS = new Set([
  'GIT_ALLOW_PROTOCOL',
  'GIT_PROTOCOL',
  'GIT_PROXY_COMMAND',
  'GIT_UPLOAD_PACK',
  'GIT_RECEIVE_PACK',
  'GIT_EXTERNAL_DIFF',
  'GIT_SSL_NO_VERIFY',
  'GIT_HTTP_PROXY_AUTHMETHOD',
]);

const UNSAFE_GH_ENV_VARS = new Set([
  'GH_REPO',
  'GH_HOST',
  'GH_CONFIG_DIR',
  'GH_ENTERPRISE_TOKEN',
  'GH_PATH',
]);

const GIT_CONFIG_INDEXED_VAR = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

function isUnsafeGitGhEnvVar(key: string): boolean {
  return (
    STRIPPED_GIT_ENV_VARS.has(key) ||
    UNSAFE_EXTRA_GIT_ENV_VARS.has(key) ||
    UNSAFE_GH_ENV_VARS.has(key) ||
    GIT_CONFIG_INDEXED_VAR.test(key)
  );
}

/**
 * Returns true when `env` contains any Git or GitHub CLI override variable that
 * could redirect execution away from the worktree binding verified by DROIDEX.
 */
function hasUnsafeGitGhEnv(env: Readonly<Record<string, unknown>> = process.env): boolean {
  for (const [key, value] of Object.entries(env)) {
    if (!isUnsafeGitGhEnvVar(key)) continue;
    if (typeof value === 'string' ? value.length > 0 : value !== undefined && value !== null) {
      return true;
    }
  }
  return false;
}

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

function normalizeRealpath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
}

export interface ResolvedWorktreeGitBinding {
  remote: string;
  repo?: string;
  pushRepo?: string;
  checkedOut?: string;
  defaultBranch?: string;
  branchRemote?: string;
  /** True only when process.env and repo config have no Git/GH redirection overrides. */
  envSafe: boolean;
  ghRepoSafe: boolean;
}

/**
 * Verifies a worktree's effective git remote (fetch and push URLs, including pushurl
 * and insteadOf rewrites), checked-out branch, and gh-resolved config in a controlled
 * git execution environment. Fails closed (repo = undefined) if URLs diverge or cannot
 * be proven to resolve to one canonical repository matching `expectedRoot`.
 */
export async function resolveWorktreeGitBinding(
  worktree: string,
  expectedRoot?: string,
  remote = 'origin',
): Promise<ResolvedWorktreeGitBinding> {
  const ambientEnvSafe = !hasUnsafeGitGhEnv(process.env);
  const topLevel = (await runControlledGit(worktree, ['rev-parse', '--show-toplevel']))?.trim();
  if (!topLevel || normalizeRealpath(topLevel) !== normalizeRealpath(worktree)) {
    return { remote, envSafe: false, ghRepoSafe: false };
  }

  const checkedOut = (
    await runControlledGit(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  )?.trim();
  const fetchRepo = canonicalSingleRepo(
    await runControlledGit(worktree, ['remote', 'get-url', '--all', remote]),
  );
  const pushRepo = canonicalSingleRepo(
    await runControlledGit(worktree, ['remote', 'get-url', '--all', '--push', remote]),
  );
  let repo = fetchRepo && pushRepo && fetchRepo === pushRepo ? fetchRepo : undefined;

  if (repo && expectedRoot) {
    const rootFetch = canonicalSingleRepo(
      await runControlledGit(expectedRoot, ['remote', 'get-url', '--all', remote]),
    );
    const rootPush = canonicalSingleRepo(
      await runControlledGit(expectedRoot, ['remote', 'get-url', '--all', '--push', remote]),
    );
    if (!rootFetch || !rootPush || rootFetch !== repo || rootPush !== repo) {
      repo = undefined;
    }
  }

  const remoteHead = (
    await runControlledGit(worktree, [
      'symbolic-ref',
      '--quiet',
      '--short',
      `refs/remotes/${remote}/HEAD`,
    ])
  )?.trim();
  const prefix = `${remote}/`;
  const defaultBranch = remoteHead?.startsWith(prefix)
    ? remoteHead.slice(prefix.length)
    : undefined;

  const branchRemote = checkedOut
    ? (await runControlledGit(worktree, ['config', '--get', `branch.${checkedOut}.remote`]))?.trim()
    : undefined;

  let gitConfigSafe = true;
  for (const key of [
    'core.hooksPath',
    'core.sshCommand',
    'core.fsmonitor',
    `remote.${remote}.receivepack`,
    `remote.${remote}.uploadpack`,
  ]) {
    const configured = (await runControlledGit(worktree, ['config', '--get-all', key]))?.trim();
    if (configured) {
      gitConfigSafe = false;
      break;
    }
  }

  let ghRepoSafe = repo !== undefined && ambientEnvSafe;
  if (ghRepoSafe && repo) {
    const remotesRaw = await runControlledGit(worktree, ['remote']);
    const remoteNames = (remotesRaw ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (remoteNames.some((name) => name !== remote)) {
      ghRepoSafe = false;
    }
    const ghResolved = ghRepoSafe
      ? await runControlledGit(worktree, ['config', '--get-regexp', '^remote\\..*\\.gh-resolved$'])
      : undefined;
    if (ghResolved) {
      for (const line of ghResolved.split(/\r?\n/).filter(Boolean)) {
        const match = /^remote\.([^.\s]+)\.gh-resolved\s+(.+)$/.exec(line.trim());
        if (!match) {
          ghRepoSafe = false;
          break;
        }
        const [, resolvedRemote, resolvedValue] = match;
        if (resolvedRemote !== remote) {
          ghRepoSafe = false;
          break;
        }
        const val = resolvedValue.trim();
        if (val !== 'base' && normalizeGhRepo(val) !== repo.toLowerCase()) {
          ghRepoSafe = false;
          break;
        }
      }
    }
  }

  return {
    remote,
    ...(repo && { repo, pushRepo: repo }),
    ...(checkedOut && { checkedOut }),
    ...(defaultBranch && { defaultBranch }),
    ...(branchRemote && { branchRemote }),
    envSafe: ambientEnvSafe && gitConfigSafe,
    ghRepoSafe,
  };
}

/** Controlled-environment canonical `host/owner/repo` check for a worktree or repository root. */
export async function readControlledWorktreeRepo(
  cwd: string,
  expectedRoot?: string,
  remote = 'origin',
): Promise<string | undefined> {
  const resolved = await resolveWorktreeGitBinding(cwd, expectedRoot, remote);
  return resolved.repo;
}

export interface BotChildAllowBinding {
  worktree: string;
  branch: string;
  remote?: string;
  checkedOut?: string;
  /** Canonical `host/owner/repo` verified from the effective worktree remote, lowercased. */
  repo?: string;
  /** Effective canonical push repo when checked separately (must match `repo`). */
  pushRepo?: string;
  /** Default branch of the remote (e.g. `main`, `develop`); pushes targeting it are refused. */
  defaultBranch?: string;
  /** Configured `branch.<checkedOut>.remote`, if any. */
  branchRemote?: string;
  /** Whether process env and repo config are free of Git/GH redirection overrides. */
  envSafe?: boolean;
  /** Whether `gh` default repository resolution in this worktree is verified safe. */
  ghRepoSafe?: boolean;
}
const FORBIDDEN_UNQUOTED = new Set([
  ';',
  '|',
  '&',
  '>',
  '<',
  '(',
  ')',
  '`',
  '$',
  '{',
  '}',
  '#',
  '~',
  '*',
  '?',
  '[',
  ']',
  '!',
]);

const DEFAULT_BRANCHES = new Set(['main', 'master']);

/**
 * Parses a single shell command with zero shell operators, redirections,
 * subshells, substitutions, variable expansions, or globs. Returns `undefined`
 * if anything cannot be proven to be one simple command.
 */
function parseSimpleShellCommand(command: string): string[] | undefined {
  if (!command.trim() || /[\r\n\0]/.test(command)) return undefined;
  const words: string[] = [];
  let word: string | undefined;
  let quote: '' | "'" | '"' = '';

  const append = (ch: string) => {
    word = (word ?? '') + ch;
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else append(ch);
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = '';
      } else if (ch === '$' || ch === '`') {
        return undefined;
      } else if (ch === '\\') {
        if (i + 1 >= command.length) return undefined;
        const next = command[++i];
        append('\\$"`'.includes(next) ? next : `\\${next}`);
      } else {
        append(ch);
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      append('');
      quote = ch;
    } else if (ch === '\\') {
      if (i + 1 >= command.length) return undefined;
      append(command[++i]);
    } else if (FORBIDDEN_UNQUOTED.has(ch)) {
      return undefined;
    } else if (/\s/.test(ch)) {
      if (word !== undefined) {
        words.push(word);
        word = undefined;
      }
    } else {
      append(ch);
    }
  }

  if (quote !== '') return undefined;
  if (word !== undefined) words.push(word);
  if (words.length === 0) return undefined;
  // Reject leading env assignments (`GIT_SSH_COMMAND=... git fetch`).
  if (/^[A-Za-z_]\w*=/.test(words[0])) return undefined;
  return words;
}

function insideWorktree(worktree: string, target: string): boolean {
  if (!target || target === '-') return false;
  const rel = relative(resolve(worktree), resolve(worktree, target));
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function normalizeGhRepo(value: string): string | undefined {
  const cleaned = value
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length === 2) return `github.com/${parts[0]}/${parts[1]}`;
  if (parts.length === 3) return `${parts[0]}/${parts[1]}/${parts[2]}`;
  return undefined;
}

// gh resolves an `OWNER/REPO` without a host through its own default host, which may be
// an Enterprise server, so only an exact `HOST/OWNER/REPO` pins the destination.
function matchesBindingRepo(repoFlag: string, bindingRepo: string | undefined): boolean {
  if (!bindingRepo) return false;
  return repoFlag.trim().toLowerCase() === bindingRepo.toLowerCase();
}

function allowGit(args: string[], binding: BotChildAllowBinding): boolean {
  if (binding.envSafe === false || (binding.envSafe !== true && hasUnsafeGitGhEnv(process.env))) {
    return false;
  }
  let index = 0;
  // Only allow `-C <exact-worktree>` before the subcommand; reject `-c`, `--git-dir`, etc.
  while (args[index]?.startsWith('-')) {
    const flag = args[index++];
    if (flag === '-C') {
      const dir = args[index++];
      if (!dir || resolve(binding.worktree, dir) !== resolve(binding.worktree)) return false;
    } else if (flag.startsWith('-C') && flag.length > 2) {
      if (resolve(binding.worktree, flag.slice(2)) !== resolve(binding.worktree)) return false;
    } else {
      return false;
    }
  }
  const subcommand = args[index++];
  const rest = args.slice(index);
  if (subcommand === 'fetch') return allowGitFetch(rest, binding);
  if (subcommand === 'push') return allowGitPush(rest, binding);
  return false;
}

const FETCH_BOOL_FLAGS = new Set([
  '-p',
  '--prune',
  '--prune-tags',
  '-t',
  '--tags',
  '--no-tags',
  '-q',
  '--quiet',
  '-v',
  '--verbose',
  '--atomic',
  '--refetch',
  '--no-auto-gc',
  '--no-write-fetch-head',
]);

function allowGitFetch(args: string[], binding: BotChildAllowBinding): boolean {
  if (!binding.repo) return false;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('-')) {
      if (FETCH_BOOL_FLAGS.has(arg)) continue;
      if (arg === '--depth') {
        const depth = args[++i];
        if (!depth || !/^\d+$/.test(depth)) return false;
        continue;
      }
      if (/^--depth=\d+$/.test(arg)) continue;
      return false;
    }
    operands.push(arg);
  }
  if (operands.length > 2) return false;
  const expectedRemote = binding.remote ?? 'origin';
  const remote = operands.at(0);
  const refspec = operands.at(1);
  if (remote === undefined) {
    if (binding.checkedOut !== binding.branch) return false;
    if (binding.branchRemote !== undefined && binding.branchRemote !== expectedRemote) return false;
  } else if (remote !== expectedRemote) {
    return false;
  }
  if (refspec !== undefined) {
    // Reject refspecs with `:` or leading `+` so fetch cannot overwrite local branches.
    if (refspec.includes(':') || refspec.startsWith('+') || refspec.startsWith('-')) {
      return false;
    }
  }
  return true;
}

const PUSH_BOOL_FLAGS = new Set([
  '-u',
  '--set-upstream',
  '--porcelain',
  '-q',
  '--quiet',
  '-v',
  '--verbose',
  '--atomic',
  '--progress',
]);

function allowGitPush(args: string[], binding: BotChildAllowBinding): boolean {
  const effectivePushRepo = binding.pushRepo ?? binding.repo;
  if (!binding.repo || !effectivePushRepo || effectivePushRepo !== binding.repo) return false;
  const operands: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('-')) {
      if (PUSH_BOOL_FLAGS.has(arg)) continue;
      return false;
    }
    operands.push(arg);
  }
  // Require both an explicit verified remote and an explicit fully qualified destination refspec.
  if (operands.length !== 2) return false;
  const expectedRemote = binding.remote ?? 'origin';
  if (operands[0] !== expectedRemote) return false;

  const refspec = operands[1];
  if (!refspec || refspec.startsWith('+') || refspec.startsWith(':') || refspec.endsWith(':')) {
    return false;
  }
  const parts = refspec.split(':');
  if (parts.length !== 2) return false;
  const [src, dst] = parts;
  const fullBranch = `refs/heads/${binding.branch}`;
  if (dst !== fullBranch) return false;
  return src === fullBranch || (src === 'HEAD' && binding.checkedOut === binding.branch);
}

const GH_READ_BOOL_FLAGS = new Set([
  '--comments',
  '--required',
  '--fail-fast',
  '--patch',
  '--name-only',
  '--stat',
]);
const GH_READ_VALUE_FLAGS = new Set(['--json', '-q', '--jq', '-t', '--template', '--color']);

function allowGhPrRead(args: string[], binding: BotChildAllowBinding): boolean {
  if (!binding.repo) return false;
  const operands: string[] = [];
  let explicitRepo: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('-')) {
      if (GH_READ_BOOL_FLAGS.has(arg)) continue;
      if (arg === '-R' || arg === '--repo') {
        if (explicitRepo !== undefined) return false;
        const repo = args[++i];
        if (!repo || !matchesBindingRepo(repo, binding.repo)) return false;
        explicitRepo = repo;
        continue;
      }
      if (arg.startsWith('--repo=')) {
        if (explicitRepo !== undefined) return false;
        const repo = arg.slice('--repo='.length);
        if (!repo || !matchesBindingRepo(repo, binding.repo)) return false;
        explicitRepo = repo;
        continue;
      }
      const eq = arg.indexOf('=');
      if (eq > 0 && GH_READ_VALUE_FLAGS.has(arg.slice(0, eq))) continue;
      if (GH_READ_VALUE_FLAGS.has(arg)) {
        if (++i >= args.length) return false;
        continue;
      }
      return false;
    }
    operands.push(arg);
  }
  if (operands.length > 1) return false;
  let explicitUrl = false;
  if (operands[0] && /^https?:\/\//i.test(operands[0])) {
    const prRepo = canonicalPrRepo(operands[0]);
    if (!prRepo || prRepo !== binding.repo.toLowerCase()) return false;
    explicitUrl = true;
  }
  // Never rely on gh's implicit BaseRepo() remote/fork-network lookup; require explicit -R or full PR URL.
  return explicitRepo !== undefined || explicitUrl;
}

const GH_CREATE_BOOL_FLAGS = new Set([
  '-d',
  '--draft',
  '-f',
  '--fill',
  '--fill-first',
  '--fill-verbose',
  '--no-maintainer-edit',
  '--dry-run',
]);
const GH_CREATE_VALUE_FLAGS = new Set([
  '-t',
  '--title',
  '-b',
  '--body',
  '-B',
  '--base',
  '-l',
  '--label',
  '-a',
  '--assignee',
  '-r',
  '--reviewer',
  '-m',
  '--milestone',
]);

function headMatchesBinding(head: string, binding: BotChildAllowBinding): boolean {
  if (head === binding.branch) return true;
  if (binding.repo) {
    const owner = binding.repo.toLowerCase().split('/')[1];
    if (owner && head.toLowerCase() === `${owner}:${binding.branch.toLowerCase()}`) return true;
  }
  return false;
}

function allowGhPrCreate(args: string[], binding: BotChildAllowBinding): boolean {
  if (!binding.repo) return false;
  let explicitHead: string | undefined;
  let explicitRepo: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) return false;
    if (GH_CREATE_BOOL_FLAGS.has(arg)) continue;
    if (arg === '-H' || arg === '--head') {
      if (explicitHead !== undefined) return false;
      explicitHead = args[++i];
      if (!explicitHead) return false;
      continue;
    }
    if (arg.startsWith('--head=')) {
      if (explicitHead !== undefined) return false;
      explicitHead = arg.slice('--head='.length);
      if (!explicitHead) return false;
      continue;
    }
    if (arg === '-F' || arg === '--body-file') {
      const file = args[++i];
      if (!file || !insideWorktree(binding.worktree, file)) return false;
      continue;
    }
    if (arg.startsWith('--body-file=')) {
      if (!insideWorktree(binding.worktree, arg.slice('--body-file='.length))) return false;
      continue;
    }
    if (arg === '-R' || arg === '--repo') {
      if (explicitRepo !== undefined) return false;
      const repo = args[++i];
      if (!repo || !matchesBindingRepo(repo, binding.repo)) return false;
      explicitRepo = repo;
      continue;
    }
    if (arg.startsWith('--repo=')) {
      if (explicitRepo !== undefined) return false;
      const repo = arg.slice('--repo='.length);
      if (!repo || !matchesBindingRepo(repo, binding.repo)) return false;
      explicitRepo = repo;
      continue;
    }
    const eq = arg.indexOf('=');
    if (eq > 0 && GH_CREATE_VALUE_FLAGS.has(arg.slice(0, eq))) continue;
    if (GH_CREATE_VALUE_FLAGS.has(arg)) {
      if (++i >= args.length) return false;
      continue;
    }
    return false;
  }
  // Require both explicit -R/--repo and explicit -H/--head bound to the verified repo and branch.
  return (
    explicitRepo !== undefined &&
    explicitHead !== undefined &&
    headMatchesBinding(explicitHead, binding)
  );
}

function allowGh(args: string[], binding: BotChildAllowBinding): boolean {
  if (binding.envSafe !== true) return false;
  if (args[0] !== 'pr') return false;
  const sub = args[1];
  const rest = args.slice(2);
  if (sub === 'view' || sub === 'checks' || sub === 'diff') return allowGhPrRead(rest, binding);
  if (sub === 'create') return allowGhPrCreate(rest, binding);
  return false;
}

const NPM_CI_BOOL_FLAGS = new Set([
  '--prefer-offline',
  '--offline',
  '--no-audit',
  '--no-fund',
  '--silent',
  '-s',
  '--ignore-scripts',
  '--workspaces',
]);
const NPM_CI_VALUE_FLAGS = new Set(['--loglevel', '--omit', '--include', '--workspace', '-w']);

function allowNpmCi(args: string[]): boolean {
  if (args[0] !== 'ci') return false;
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) return false;
    if (NPM_CI_BOOL_FLAGS.has(arg)) continue;
    const eq = arg.indexOf('=');
    if (eq > 0 && NPM_CI_VALUE_FLAGS.has(arg.slice(0, eq))) continue;
    if (NPM_CI_VALUE_FLAGS.has(arg)) {
      if (++i >= args.length) return false;
      continue;
    }
    return false;
  }
  return true;
}

function allowFrozenInstall(
  args: string[],
  subcommands: readonly string[],
  requiredFlags: readonly string[],
  allowedFlags: ReadonlySet<string>,
  optionalSubcommand = false,
): boolean {
  let index = 0;
  if (subcommands.includes(args[0])) index = 1;
  else if (!optionalSubcommand) return false;

  let frozen = false;
  for (let i = index; i < args.length; i += 1) {
    const arg = args[i];
    if (!allowedFlags.has(arg)) return false;
    if (requiredFlags.includes(arg)) frozen = true;
  }
  return frozen;
}

const PNPM_FLAGS = new Set([
  '--frozen-lockfile',
  '--offline',
  '--prefer-offline',
  '--ignore-scripts',
  '--silent',
  '-s',
  '--prod',
  '-P',
  '--dev',
  '-D',
]);
const YARN_FLAGS = new Set([
  '--frozen-lockfile',
  '--immutable',
  '--offline',
  '--prefer-offline',
  '--ignore-scripts',
  '--silent',
  '--non-interactive',
]);
const BUN_FLAGS = new Set([
  '--frozen-lockfile',
  '--no-save',
  '--production',
  '--ignore-scripts',
  '--silent',
]);

/**
 * Section 4.3 writer child allow-list: a parsed single command with no shell
 * operators that is `git fetch`, `git push` of the binding's own branch to its
 * own remote, `gh pr view|checks|diff`, `gh pr create` with the binding's
 * branch as head, or a lockfile package install.
 */
const INVALID_BRANCH = /[\s\0~^:?*[\]\\]|\.\.|^[-/]|\/$/;

export function isAllowListedBotCommand(command: string, binding: BotChildAllowBinding): boolean {
  if (
    !binding.branch ||
    INVALID_BRANCH.test(binding.branch) ||
    DEFAULT_BRANCHES.has(binding.branch) ||
    (binding.defaultBranch !== undefined && binding.branch === binding.defaultBranch)
  ) {
    return false;
  }
  const argv = parseSimpleShellCommand(command);
  if (!argv) return false;
  const [tool, ...args] = argv;
  switch (tool) {
    case 'git':
      return allowGit(args, binding);
    case 'gh':
      return allowGh(args, binding);
    case 'npm':
      return allowNpmCi(args);
    case 'pnpm':
      return allowFrozenInstall(args, ['install', 'i'], ['--frozen-lockfile'], PNPM_FLAGS);
    case 'yarn':
      return allowFrozenInstall(
        args,
        ['install'],
        ['--frozen-lockfile', '--immutable'],
        YARN_FLAGS,
        true,
      );
    case 'bun':
      return allowFrozenInstall(args, ['install', 'i'], ['--frozen-lockfile'], BUN_FLAGS);
    default:
      return false;
  }
}

/**
 * Evaluates a writer child's native approval request against Section 4.3.
 * Allowed steps run once with no wake and no user decision; sandbox
 * expansions, gated actions, and anything unreadable escalate.
 */
function requestsCommandSandboxExpansion(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const check = (obj: Record<string, unknown>): boolean => {
    if (obj.dangerouslyDisableSandbox === true) return true;
    if (obj.additionalPermissions != null || obj.additional_permissions != null) return true;
    const perm = obj.sandboxPermissions ?? obj.sandbox_permissions;
    if (typeof perm === 'string' && perm.length > 0 && perm !== 'use_default') return true;
    return false;
  };
  const record = raw as Record<string, unknown>;
  if (check(record)) return true;
  if (record.input && typeof record.input === 'object') {
    if (check(record.input as Record<string, unknown>)) return true;
  }
  return false;
}

function hasUnsafeRawEnv(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const check = (obj: Record<string, unknown>): boolean => {
    if (obj.env && typeof obj.env === 'object') {
      return hasUnsafeGitGhEnv(obj.env as Record<string, unknown>);
    }
    return false;
  };
  const record = raw as Record<string, unknown>;
  if (check(record)) return true;
  if (record.input && typeof record.input === 'object') {
    if (check(record.input as Record<string, unknown>)) return true;
  }
  return false;
}

export function allowBotChildStep(
  approval: ProviderApprovalRequest,
  binding: BotChildAllowBinding & { provider: ProviderKind },
): boolean {
  if (
    requestsSandboxAccess(approval.request.kind, approval.request.raw) ||
    requestsCommandSandboxExpansion(approval.request.raw)
  ) {
    return false;
  }
  const command = singleShellCommand(approval, {
    worktree: binding.worktree,
    provider: binding.provider,
  });
  if (!command) return false;
  if (classifyApproval(approval, worktreeGateContext(binding.worktree)) !== 'none') return false;
  const effectiveBinding = hasUnsafeRawEnv(approval.request.raw)
    ? { ...binding, envSafe: false }
    : binding;
  return isAllowListedBotCommand(command, effectiveBinding);
}
