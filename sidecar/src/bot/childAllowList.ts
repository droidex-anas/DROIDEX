import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { ProviderKind } from '@droidex/protocol';
import {
  classifyApproval,
  gatePrompts,
  requestsSandboxAccess,
  singleShellCommand,
  worktreeGateContext,
} from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { git } from '../gitWorktrees.js';
import { canonicalPrRepo, canonicalRemoteRepo } from '../pullRequests/prRepo.js';
import { objectValue } from '../values.js';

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

function normalizeRealpath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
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
  if (!topLevel || normalizeRealpath(topLevel) !== normalizeRealpath(cwd)) return undefined;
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

/** What a step may rest on, read only for one that needs it. */
export interface BotChildAllowBinding {
  worktree: string;
  /** Canonical `host/owner/repo` of the worktree's origin, lowercased. */
  readRepo: () => Promise<string | undefined>;
  isUntouched: () => Promise<boolean>;
}

/** Programs Git starts for a file as it reads, adds or merges it. */
const FILE_PROGRAMS = String.raw`^(filter\..*\.(clean|smudge|process)|merge\..*\.driver)$`;
/** One the repository sets up for itself. Git LFS alone is installed, and `true` does nothing. */
const OWN_PROGRAM = /^(?:local|worktree)\t(\S+) (?!git-lfs [\w\s%-]*$|true$)/m;

/** Refuses a repository whose Git config runs a program of its own, which the child could have changed. */
export async function requireNoOwnPrograms(cwd: string): Promise<void> {
  const args = ['config', '--show-scope', '--get-regexp', FILE_PROGRAMS];
  const set = await git(cwd, args).catch((error: unknown) => {
    // What Git answers when none is set.
    if (objectValue(error)?.code === 1) return '';
    throw error;
  });
  const own = OWN_PROGRAM.exec(set)?.[1];
  if (own !== undefined)
    throw new Error(
      `This repository has Git run a program of its own for files (${own}), which DROIDEX does not do for you. Report it, so the user can take this step.`,
    );
}

/** Whether a worktree holds nothing but `commit`, ignored files included, so what an install runs from it is not its child's. */
export async function isUntouched(worktree: string, commit: string): Promise<boolean> {
  const isReadable = await requireNoOwnPrograms(worktree).then(
    () => true,
    () => false,
  );
  if (!isReadable) return false;
  const [head, changes] = await Promise.all([
    readCheckoutGit(worktree, ['rev-parse', 'HEAD']),
    readCheckoutGit(worktree, ['status', '--porcelain', '--ignored', '--untracked-files=normal']),
  ]);
  return head?.trim() === commit && changes === '';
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

// gh resolves an `OWNER/REPO` without a host through its own default host, which may be
// an Enterprise server, so only an exact `HOST/OWNER/REPO` pins the destination.
function matchesRepo(repoFlag: string, repo: string): boolean {
  return repoFlag.trim().toLowerCase() === repo.toLowerCase();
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

function readsPrOf(repo: string, args: string[]): boolean {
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
        const named = args[++i];
        if (!named || !matchesRepo(named, repo)) return false;
        explicitRepo = named;
        continue;
      }
      if (arg.startsWith('--repo=')) {
        if (explicitRepo !== undefined) return false;
        const named = arg.slice('--repo='.length);
        if (!named || !matchesRepo(named, repo)) return false;
        explicitRepo = named;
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
    if (!prRepo || prRepo !== repo.toLowerCase()) return false;
    explicitUrl = true;
  }
  // Never rely on gh's implicit BaseRepo() remote/fork-network lookup; require explicit -R or full PR URL.
  return explicitRepo !== undefined || explicitUrl;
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

function isLockfileInstall([tool, ...args]: string[]): boolean {
  switch (tool) {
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
 * Section 4.3 writer child allow-list: a parsed single command with no shell
 * operators that is `gh pr view|checks|diff` on its own repository, or a package
 * install from the lockfile before the child changed anything. An install runs
 * what the worktree names, and outside the sandbox, even without scripts.
 * What a writer does with Git goes through childGit.
 */
export async function isAllowListedBotCommand(
  command: string,
  { readRepo, isUntouched: untouched }: BotChildAllowBinding,
): Promise<boolean> {
  const argv = parseSimpleShellCommand(command);
  if (!argv) return false;
  const [tool, group, verb, ...rest] = argv;
  if (tool === 'gh') {
    if (group !== 'pr' || !['view', 'checks', 'diff'].includes(verb)) return false;
    const repo = await readRepo();
    return repo !== undefined && readsPrOf(repo, rest);
  }
  return isLockfileInstall(argv) && (await untouched());
}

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

/** A step that sets its own environment may run another program under a trusted name. */
function setsEnv(raw: unknown): boolean {
  return [raw, objectValue(raw)?.input].some(
    (step) => Object.keys(objectValue(objectValue(step)?.env) ?? {}).length > 0,
  );
}

const OWN_TOOL_STEP =
  /(?:^|[;&|(\n]\s*)git\s+(?!lfs|submodule|clone)|\bgh\s+pr\s+(?:create|comment|edit|ready)\b/;

/**
 * Whether a step is the Git or pull request work childGit does, so nobody is
 * asked to let it leave the sandbox. It brings in no LFS files, submodules or
 * other repositories, so those the user can still allow.
 */
export function hasOwnTool(approval: ProviderApprovalRequest): boolean {
  return gatePrompts(approval).some(({ command }) => !!command && OWN_TOOL_STEP.test(command));
}

/**
 * Evaluates a writer child's native approval request against Section 4.3.
 * Allowed steps run once with no wake and no user decision; sandbox
 * expansions, gated actions, and anything unreadable escalate.
 */
export async function allowBotChildStep(
  approval: ProviderApprovalRequest,
  binding: BotChildAllowBinding & { provider: ProviderKind },
): Promise<boolean> {
  if (
    requestsSandboxAccess(approval.request.kind, approval.request.raw) ||
    requestsCommandSandboxExpansion(approval.request.raw) ||
    setsEnv(approval.request.raw)
  ) {
    return false;
  }
  const command = singleShellCommand(approval, {
    worktree: binding.worktree,
    provider: binding.provider,
  });
  if (!command) return false;
  if (classifyApproval(approval, worktreeGateContext(binding.worktree)) !== 'none') return false;
  return isAllowListedBotCommand(command, binding);
}
