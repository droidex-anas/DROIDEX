import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ProviderKind } from '@droidex/protocol';
import {
  checkedOutBranch,
  classifyApproval,
  requestsSandboxAccess,
  singleShellCommand,
  worktreeGateContext,
} from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { canonicalPrRepo } from '../pullRequests/prSnapshot.js';

export interface BotChildAllowBinding {
  worktree: string;
  branch: string;
  remote?: string;
  checkedOut?: string;
  /** Canonical `host/owner/repo` of the worktree remote, lowercased. */
  repo?: string;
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

function matchesBindingRepo(repoFlag: string, bindingRepo: string | undefined): boolean {
  if (!bindingRepo) return false;
  return normalizeGhRepo(repoFlag) === bindingRepo.toLowerCase();
}

function allowGit(args: string[], binding: BotChildAllowBinding): boolean {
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
  '--all',
  '--atomic',
  '--refetch',
  '--no-auto-gc',
  '--no-write-fetch-head',
]);

function allowGitFetch(args: string[], binding: BotChildAllowBinding): boolean {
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
  if (remote !== undefined && remote !== expectedRemote) return false;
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
  if (operands.length > 2) return false;
  const expectedRemote = binding.remote ?? 'origin';
  const current = binding.checkedOut ?? checkedOutBranch(binding.worktree);
  const fullBranch = `refs/heads/${binding.branch}`;

  if (operands.length === 0) return current === binding.branch;
  if (operands[0] !== expectedRemote) return false;
  if (operands.length === 1) return current === binding.branch;

  const refspec = operands[1];
  if (!refspec || refspec.startsWith('+') || refspec.startsWith(':') || refspec.endsWith(':')) {
    return false;
  }
  const parts = refspec.split(':');
  if (parts.length > 2) return false;
  if (parts.length === 1) {
    return (
      refspec === binding.branch ||
      refspec === fullBranch ||
      (refspec === 'HEAD' && current === binding.branch)
    );
  }
  const [src, dst] = parts;
  const dstOk = dst === binding.branch || dst === fullBranch;
  const srcOk =
    src === binding.branch || src === fullBranch || (src === 'HEAD' && current === binding.branch);
  return dstOk && srcOk;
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
  const operands: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith('-')) {
      if (GH_READ_BOOL_FLAGS.has(arg)) continue;
      if (arg === '-R' || arg === '--repo') {
        const repo = args[++i];
        if (!repo || !matchesBindingRepo(repo, binding.repo)) return false;
        continue;
      }
      if (arg.startsWith('--repo=')) {
        if (!matchesBindingRepo(arg.slice('--repo='.length), binding.repo)) return false;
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
  if (operands[0] && /^https?:\/\//i.test(operands[0])) {
    const prRepo = canonicalPrRepo(operands[0]);
    if (!prRepo || (binding.repo && prRepo !== binding.repo.toLowerCase())) return false;
  }
  return true;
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
  let explicitHead: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) return false;
    if (GH_CREATE_BOOL_FLAGS.has(arg)) continue;
    if (arg === '-H' || arg === '--head') {
      explicitHead = args[++i];
      if (!explicitHead) return false;
      continue;
    }
    if (arg.startsWith('--head=')) {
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
      const repo = args[++i];
      if (!repo || !matchesBindingRepo(repo, binding.repo)) return false;
      continue;
    }
    if (arg.startsWith('--repo=')) {
      if (!matchesBindingRepo(arg.slice('--repo='.length), binding.repo)) return false;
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
  if (explicitHead !== undefined) return headMatchesBinding(explicitHead, binding);
  const current = binding.checkedOut ?? checkedOutBranch(binding.worktree);
  return current === binding.branch;
}

function allowGh(args: string[], binding: BotChildAllowBinding): boolean {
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
export function isAllowListedBotCommand(command: string, binding: BotChildAllowBinding): boolean {
  if (!binding.branch || DEFAULT_BRANCHES.has(binding.branch)) return false;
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
  return isAllowListedBotCommand(command, binding);
}
