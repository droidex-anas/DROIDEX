import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { harnessDefinition, type ProviderKind } from '@droidex/protocol';
import { effectivePermissionToolUses } from '../automations/permissionPolicy.js';
import { COMPUTER_USE_CONFIRMATION } from '../computerUse/computerUsePolicy.js';
import { CONNECTOR_CONFIRMATION } from '../connectors/connectorPolicy.js';
import { canonicalPath } from '../filesystemPaths.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { SIMULATOR_CONFIRMATION } from '../simulator/simulatorPolicy.js';
import { objectValue, stringValue, trimmedString, uniqueStrings } from '../values.js';
import {
  classifyGatePrompt,
  type GateContext,
  type GateKind,
  type GatePrompt,
  type PullRequestMerge,
} from './gateNet.js';

function gitBranch(dir: string, ref: 'HEAD' | 'refs/remotes/origin/HEAD'): string | undefined {
  let root: string;
  try {
    root = realpathSync(dir);
  } catch {
    root = resolve(dir);
  }
  try {
    for (; ; root = dirname(root)) {
      const git = join(root, '.git');
      const entry = statSync(git, { throwIfNoEntry: false });
      if (!entry) {
        if (root === dirname(root)) return;
        continue;
      }
      const gitDir = entry.isDirectory()
        ? git
        : /^gitdir: (.+)$/m.exec(readFileSync(git, 'utf8'))?.[1];
      if (!gitDir) return;
      let folder = resolve(root, gitDir);
      if (ref !== 'HEAD' && !entry.isDirectory()) {
        folder = resolve(folder, readFileSync(join(folder, 'commondir'), 'utf8').trim());
      }
      const head = readFileSync(join(folder, ref), 'utf8');
      return /^ref: refs\/(?:heads|remotes\/origin)\/(.+)$/m.exec(head)?.[1];
    }
  } catch {
    // A checkout in the middle of removal may only have its launch branch available.
    return undefined;
  }
}

export function checkedOutBranch(dir: string) {
  return gitBranch(dir, 'HEAD');
}

export type ApprovalGate = 'none' | 'unreadable' | { kind: GateKind; detail: string };

const userOnly = new Set([
  'spec',
  'exit_spec_mode',
  'mission_plan',
  'propose_mission',
  'start_mission_run',
  'switch_mode',
  COMPUTER_USE_CONFIRMATION,
  CONNECTOR_CONFIRMATION,
  SIMULATOR_CONFIRMATION,
]);
const shells = new Set(['exec', 'bash', 'execute', 'commandexecution', 'shell']);

function filePrompt(value: unknown): GatePrompt {
  const file = objectValue(value);
  const deleting = [
    file?.operation,
    objectValue(file?.kind)?.type,
    file?.type,
    file?.action,
  ].includes('delete');
  const paths = [file?.path, file?.filePath, file?.fileName, file?.relativePath, file?.movePath];
  return {
    toolKind: deleting ? 'delete' : 'edit',
    filePaths: uniqueStrings(paths.map(trimmedString)),
  };
}

function toolName(raw: Record<string, unknown>, details: Record<string, unknown>) {
  const meta = objectValue(raw._meta);
  const title = trimmedString(raw.title);
  const name =
    trimmedString(details.toolName) ??
    trimmedString(objectValue(raw.toolUse)?.name) ??
    trimmedString(raw.scriptToolName) ??
    trimmedString(raw.name) ??
    trimmedString(meta?.['cognition.ai/inferenceToolName']) ??
    trimmedString(raw.toolName) ??
    trimmedString(raw.tool) ??
    trimmedString(raw.function) ??
    (title && /^[a-zA-Z0-9._-]+$/.test(title) ? title : undefined);
  return name?.toLowerCase() === 'tool' ? undefined : name;
}

function patchPrompts(patch: string): GatePrompt[] {
  const files = /^\*\*\* (Delete|Update|Add) File: (.+)(?:\r?\n\*\*\* Move to: (.+))?$/gm;
  return [...patch.matchAll(files)].map(([, operation, path, movedTo]) => ({
    toolKind: operation === 'Delete' ? 'delete' : 'edit',
    filePaths: uniqueStrings([trimmedString(path), trimmedString(movedTo)]),
  }));
}

function filePaths(
  details: Record<string, unknown>,
  input: Record<string, unknown>,
  locations: unknown,
) {
  const paths = Array.isArray(locations)
    ? locations.map((entry: unknown) => trimmedString(objectValue(entry)?.path))
    : [];
  return uniqueStrings([
    trimmedString(details.filePath),
    trimmedString(details.path),
    trimmedString(details.fileName),
    trimmedString(input.file_path),
    trimmedString(input.filePath),
    trimmedString(input.path),
    trimmedString(input.notebook_path),
    ...paths,
  ]);
}

function shellPrompts(
  raw: Record<string, unknown>,
  command?: string,
  detail?: string,
): GatePrompt[] {
  if (!command && Array.isArray(raw.commandActions) && raw.commandActions.length)
    return raw.commandActions.map((action: unknown) => ({
      toolKind: 'shell',
      command: stringValue(objectValue(action)?.command),
    }));
  return [{ toolKind: 'shell', command: command ?? detail }];
}

function toolFields(raw: Record<string, unknown>, kind: string) {
  const said = objectValue(raw.toolUse)?.input ?? raw.rawInput ?? raw.input;
  // A tool that takes nothing but a patch is given it bare.
  const input = objectValue(said) ?? (typeof said === 'string' ? { patch: said } : {});
  const details = objectValue(raw.details) ?? raw;
  const type = (trimmedString(details.type) ?? trimmedString(raw.kind) ?? kind).toLowerCase();
  const command =
    stringValue(details.fullCommand) ??
    stringValue(details.command) ??
    stringValue(input.command) ??
    stringValue(input.cmd);
  return { input, details, type, command, name: toolName(raw, details) };
}

type ApprovalPrompt = GatePrompt & { cwd?: string };

function executionDir(fields: Record<string, unknown>) {
  return (
    stringValue(fields.workdir) ?? stringValue(fields.workingDirectory) ?? stringValue(fields.cwd)
  );
}

function toolPrompts(
  raw: Record<string, unknown>,
  kind: string,
  detail?: string,
): ApprovalPrompt[] {
  const tool = toolFields(raw, kind);
  const { type, name, details, input } = tool;
  if (userOnly.has(type)) return [{}];
  if (
    type === 'mcp_tool' ||
    kind === 'mcp' ||
    name?.startsWith('mcp__') ||
    name === 'mcp_call_tool'
  )
    return [
      {
        toolKind: 'mcp',
        mcpServer: trimmedString(details.serverName ?? input.serverName),
        mcpTool: name === 'mcp_call_tool' ? trimmedString(input.toolName) : name,
      },
    ];
  const cwd = executionDir(input) ?? executionDir(details) ?? executionDir(raw);
  const shell = shells.has(type) || shells.has(kind) || shells.has(name?.toLowerCase() ?? '');
  // OpenCode reports external tools as "other". Their paths belong to the server.
  if (
    !shell &&
    (type === 'other' || kind === 'other') &&
    name &&
    /[_-]/.test(name) &&
    name !== 'apply_patch'
  )
    return [{ toolKind: 'other', toolName: name }];
  const prompts = shell
    ? shellPrompts(raw, tool.command, detail)
    : fileOrOtherPrompts(tool, raw.locations, detail);
  return prompts.map((prompt) => ({ ...prompt, cwd }));
}

function fileOrOtherPrompts(
  { details, input, type, name, command }: ReturnType<typeof toolFields>,
  locations: unknown,
  detail?: string,
): GatePrompt[] {
  const changes = details.changes ?? details.files ?? input.files;
  if (Array.isArray(changes) && changes.length) return changes.map(filePrompt);
  const patch =
    trimmedString(details.patchContent) ??
    trimmedString(input.patch) ??
    trimmedString(input.patchText);
  const files = patch ? patchPrompts(patch) : [];
  if (files.length) return files;
  const paths = filePaths(details, input, locations);
  const deleting = [type, details.operation, name?.toLowerCase()].includes('delete');
  if (deleting || paths.length || ['edit', 'create', 'apply_patch', 'filechange'].includes(type)) {
    if (!paths.length && detail) paths.push(...detail.split('\n'));
    return [{ toolKind: deleting ? 'delete' : 'edit', filePaths: paths, command }];
  }
  return [{ command, toolName: name, toolKind: type === 'read' ? 'read' : 'other' }];
}

export type GateApproval = Pick<ProviderApprovalRequest, 'confirmationType' | 'mcpTools'> & {
  request: Pick<ProviderApprovalRequest['request'], 'kind' | 'raw'> & { detail?: string };
};

export function gatePrompts(approval: GateApproval): ApprovalPrompt[] {
  const { request, confirmationType, mcpTools } = approval;
  if (userOnly.has(request.kind) || userOnly.has(confirmationType)) return [{}];
  const raw = objectValue(request.raw) ?? {};
  if (Array.isArray(raw.toolUses)) {
    const prompts = effectivePermissionToolUses(raw).flatMap((use) =>
      toolPrompts({ cwd: executionDir(raw), ...use }, 'other'),
    );
    return prompts.length ? prompts : [{}];
  }
  if (mcpTools?.length)
    return mcpTools.map(({ serverName, toolName }) => ({
      toolKind: 'mcp',
      mcpServer: serverName,
      mcpTool: toolName,
    }));
  // ACP detail is JSON describing the input or title, not a command or path.
  const acp = 'rawInput' in raw || 'toolCallId' in raw;
  return toolPrompts(
    raw,
    request.kind === 'other' ? confirmationType.toLowerCase() : request.kind,
    acp ? undefined : request.detail,
  );
}

function singleShell(approval: GateApproval) {
  const prompts = gatePrompts(approval);
  if (prompts.length !== 1 || prompts[0].toolKind !== 'shell') return;
  const raw = objectValue(approval.request.raw);
  if (Array.isArray(raw?.toolUses) && raw.toolUses.length !== 1) return;
  const actions: unknown[] = Array.isArray(raw?.commandActions) ? raw.commandActions : [];
  if (actions.length > 1) return;
  return { ...prompts[0], action: objectValue(actions[0]) };
}

export function singleShellCommand(
  approval: ProviderApprovalRequest,
  worker?: { worktree: string; provider: ProviderKind },
): string | undefined {
  const shell = singleShell(approval);
  if (!shell) return;
  const { command, cwd, action } = shell;
  if (worker) {
    if (cwd === undefined) {
      if (!harnessDefinition(worker.provider).projects?.runsInWorktree) return;
    } else if (!cwd || canonicalPath(cwd) !== canonicalPath(worker.worktree)) return;
  }
  // Codex wraps a step in its shell, `/bin/zsh -lc '…'`. The one action it could
  // not sort into a read or a search is the step as the worker wrote it.
  const step = action?.type === 'unknown' ? stringValue(action.command) : command;
  return worker && step ? withoutOwnFolder(step, worker.worktree) : step;
}

/** A Droid worker opens most steps with a `cd` into the worktree it is already in. */
export function withoutOwnFolder(command: string, worktree: string): string {
  const cd = [worktree, `"${worktree}"`, `'${worktree}'`]
    .map((folder) => `cd ${folder} && `)
    .find((start) => command.startsWith(start));
  return cd ? command.slice(cd.length) : command;
}

// Access that outlives the step: a sandbox permissions request, or a Codex
// change that asks for a writable root for the rest of the session.
export function requestsSandboxAccess(
  kind: GateApproval['request']['kind'],
  raw: unknown,
): boolean {
  const request = objectValue(raw);
  return (kind === 'other' && !!objectValue(request?.permissions)) || request?.grantRoot != null;
}

export function worktreeGateContext(worktree: string): GateContext {
  return {
    worktree,
    branchForDir: checkedOutBranch,
    defaultBranch: gitBranch(worktree, 'refs/remotes/origin/HEAD'),
  };
}

// DROIDEX already watches the PR, and a second watch would hold the turn open for nothing.
const WATCHES_CI = /\bgh\s+(?:run\s+watch\b|pr\s+checks\b[^|;&\n]*--watch\b)/;

export function watchesCi(approval: GateApproval): boolean {
  return gatePrompts(approval).some(({ command }) => !!command && WATCHES_CI.test(command));
}

/** Only the full URL identifies the watched PR without guessing which repo gh will use. */
export function mergesWatchedPr(approval: GateApproval, url: string): boolean {
  const { kind, raw } = approval.request;
  if (kind !== 'exec' || requestsSandboxAccess(kind, raw) || approval.mcpTools?.length)
    return false;
  // Judge the whole command, never the card's description or a single parsed action.
  const shell = singleShell({ ...approval, request: { kind, raw } });
  const command = shell?.command?.trim();
  if (!command) return false;
  const step = /^\/bin\/(?:zsh|bash|sh) -lc '([^']+)'$/.exec(command)?.[1] ?? command;
  if (shell?.action && shell.action.command !== step && shell.action.command !== command)
    return false;
  const [tool, action, operation, ...args] = step.split(/ +/);
  if (tool !== 'gh' || action !== 'pr' || operation !== 'merge') return false;
  const target = args.filter((arg) => !/^(?:--squash|--rebase|--merge|-[srm])$/.test(arg));
  return args.length <= 2 && target.length === 1 && target[0].toLowerCase() === url;
}

export function blockedDuringAutoFix(approval: GateApproval, worktree: string): boolean {
  if (requestsSandboxAccess(approval.request.kind, approval.request.raw)) return true;
  // Auto-fix has a pull request to mend, and nobody watches it to answer for the user.
  if (approval.confirmationType === CONNECTOR_CONFIRMATION) return true;
  if (watchesCi(approval)) return true;
  return gatePrompts(approval).some((prompt) => {
    const { kind } = classifyGatePrompt(prompt, {
      ...(prompt.command ? worktreeGateContext(worktree) : { worktree }),
      cwd: prompt.cwd,
    });
    if (kind === 'unreadable') return prompt.toolKind === 'shell' || prompt.toolKind === 'delete';
    return kind !== 'none' && kind !== 'send-outside';
  });
}

export function classifyApproval(approval: GateApproval, context: GateContext): ApprovalGate {
  if (requestsSandboxAccess(approval.request.kind, approval.request.raw)) return 'unreadable';
  let result: ApprovalGate = 'none';
  for (const prompt of gatePrompts(approval)) {
    const { kind, reason } = classifyGatePrompt(prompt, {
      ...context,
      cwd: prompt.cwd ?? context.cwd,
    });
    if (kind === 'none') continue;
    if (kind === 'unreadable') {
      result = 'unreadable';
      continue;
    }
    const detail = prompt.command ?? prompt.filePaths?.join(', ') ?? prompt.mcpTool ?? reason;
    return { kind: kind === 'git-risk' ? 'merge-to-main' : kind, detail };
  }
  return result;
}

/**
 * The pull requests a step merges, for `mergesElsewhere` to look up, when no gate
 * holds what else it does. Undefined when one does, and none when no gate holds it at all.
 */
export function approvalMerges(
  approval: GateApproval,
  context: GateContext,
): PullRequestMerge[] | undefined {
  if (classifyApproval(approval, context) === 'none') return [];
  const mergeNotes = { merges: [], mayHaveSwitched: false };
  if (classifyApproval(approval, { ...context, mergeNotes }) === 'none') return mergeNotes.merges;
}
