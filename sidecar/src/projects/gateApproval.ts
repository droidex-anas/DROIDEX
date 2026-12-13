import { effectivePermissionToolUses } from '../automations/permissionPolicy.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { objectValue, trimmedString, uniqueStrings } from '../values.js';
import { classifyGatePrompt, type GateContext, type GateKind, type GatePrompt } from './gateNet.js';

export type ApprovalGate = 'none' | 'unreadable' | { kind: GateKind; detail: string };

const userOnly = new Set([
  'spec',
  'exit_spec_mode',
  'mission_plan',
  'propose_mission',
  'start_mission_run',
  'switch_mode',
]);
const shells = new Set(['exec', 'bash', 'execute', 'commandexecution']);

function filePrompt(value: unknown): GatePrompt {
  const file = objectValue(value);
  const path =
    trimmedString(file?.path) ?? trimmedString(file?.filePath) ?? trimmedString(file?.fileName);
  const operation = file?.operation ?? objectValue(file?.kind)?.type;
  return { toolKind: operation === 'delete' ? 'delete' : 'edit', filePaths: path ? [path] : [] };
}

function toolName(raw: Record<string, unknown>, details: Record<string, unknown>) {
  const meta = objectValue(raw._meta);
  const name =
    trimmedString(details.toolName) ??
    trimmedString(objectValue(raw.toolUse)?.name) ??
    trimmedString(raw.scriptToolName) ??
    trimmedString(raw.name) ??
    trimmedString(meta?.['cognition.ai/inferenceToolName']);
  return name?.toLowerCase() === 'tool' ? undefined : name;
}

function patchPrompts(patch: string): GatePrompt[] {
  return [...patch.matchAll(/^\*\*\* (Delete|Update|Add) File: (.+)$/gm)].map(
    ([, operation, path]) => ({
      toolKind: operation === 'Delete' ? 'delete' : 'edit',
      filePaths: [path.trim()],
    }),
  );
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
      command: trimmedString(objectValue(action)?.command),
    }));
  return [{ toolKind: 'shell', command: command ?? detail }];
}

function toolFields(raw: Record<string, unknown>, kind: string) {
  const input = objectValue(objectValue(raw.toolUse)?.input ?? raw.rawInput ?? raw.input) ?? {};
  const details = objectValue(raw.details) ?? raw;
  const type = (trimmedString(details.type) ?? trimmedString(raw.kind) ?? kind).toLowerCase();
  const command =
    trimmedString(details.fullCommand) ??
    trimmedString(details.command) ??
    trimmedString(input.command) ??
    trimmedString(input.cmd);
  return { input, details, type, command, name: toolName(raw, details) };
}

function toolPrompts(raw: Record<string, unknown>, kind: string, detail?: string): GatePrompt[] {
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
  if (shells.has(type) || shells.has(kind) || shells.has(name?.toLowerCase() ?? ''))
    return shellPrompts(raw, tool.command, detail);
  return fileOrOtherPrompts(tool, raw.locations, detail);
}

function fileOrOtherPrompts(
  { details, input, type, name, command }: ReturnType<typeof toolFields>,
  locations: unknown,
  detail?: string,
): GatePrompt[] {
  const changes = details.changes ?? details.files;
  if (Array.isArray(changes) && changes.length) return changes.map(filePrompt);
  const patch = trimmedString(details.patchContent) ?? trimmedString(input.patch);
  const files = patch ? patchPrompts(patch) : [];
  if (files.length) return files;
  const paths = filePaths(details, input, locations);
  const deleting = [type, details.operation, name?.toLowerCase()].includes('delete');
  if (deleting || paths.length || ['edit', 'create', 'apply_patch', 'filechange'].includes(type)) {
    if (!paths.length && detail) paths.push(...detail.split('\n'));
    return [{ toolKind: deleting ? 'delete' : 'edit', filePaths: paths, command }];
  }
  return [{ command, toolName: name }];
}

function gatePrompts(approval: ProviderApprovalRequest): GatePrompt[] {
  const { request, confirmationType, mcpTools } = approval;
  if (userOnly.has(request.kind) || userOnly.has(confirmationType)) return [{}];
  const raw = objectValue(request.raw) ?? {};
  if (Array.isArray(raw.toolUses)) {
    const prompts = effectivePermissionToolUses(raw).flatMap((use) => toolPrompts(use, 'other'));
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
    acp ? undefined : trimmedString(request.detail),
  );
}

export function singleShellCommand(approval: ProviderApprovalRequest): string | undefined {
  const prompts = gatePrompts(approval);
  if (prompts.length !== 1 || prompts[0].toolKind !== 'shell') return;
  const raw = objectValue(approval.request.raw);
  if (Array.isArray(raw?.toolUses) && raw.toolUses.length !== 1) return;
  if (Array.isArray(raw?.commandActions) && raw.commandActions.length > 1) return;
  return prompts[0].command;
}

export function classifyApproval(
  approval: ProviderApprovalRequest,
  context: GateContext,
): ApprovalGate {
  let result: ApprovalGate = 'none';
  for (const prompt of gatePrompts(approval)) {
    const { kind, reason } = classifyGatePrompt(prompt, context);
    if (kind === 'none') continue;
    if (kind === 'unreadable') {
      result = 'unreadable';
      continue;
    }
    const detail = prompt.command ?? prompt.filePaths?.join(', ') ?? prompt.mcpTool ?? reason;
    return { kind, detail };
  }
  return result;
}
