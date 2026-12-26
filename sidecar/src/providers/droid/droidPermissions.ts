import { ToolConfirmationType, type RequestPermissionRequestParams } from '@factory/droid-sdk';
import type { PermissionKind, PermissionRequest } from '@droidex/protocol';
import {
  automationToolDisplayTitle,
  effectivePermissionToolUses,
} from '../../automations/permissionPolicy.js';
import { mcpGrantSignature } from '../../mcpGrant.js';
import { sessionsToolDisplay } from '../../sessionsMcpPolicy.js';
import { uniqueStrings } from '../../values.js';

const PERMISSION_KIND: Record<string, PermissionKind> = {
  edit: 'edit',
  exec: 'exec',
  create: 'create',
  apply_patch: 'apply_patch',
  mcp_tool: 'mcp',
  exit_spec_mode: 'spec',
  propose_mission: 'mission_plan',
};

export function droidPermissionKind(type: unknown): PermissionKind {
  return typeof type === 'string' ? (PERMISSION_KIND[type] ?? 'other') : 'other';
}

interface ConfirmationDetail {
  type?: string;
  [k: string]: unknown;
}

// The SDK parses every request against its schema before a handler runs, so
// each tool use carries its confirmation `details` and its call `input`.
function primaryConfirmation(params: RequestPermissionRequestParams): ConfirmationDetail {
  return params.toolUses.at(0)?.details ?? {};
}

function primaryToolInput(params: RequestPermissionRequestParams): Record<string, unknown> {
  return params.toolUses.at(0)?.toolUse.input ?? {};
}

// Build a readable summary of an MCP tool request: its arguments (so the user
// can see *what* it will do, e.g. the URL a browser tool will open) plus the
// declared impact level when present.
function mcpToolDetail(c: ConfirmationDetail, input: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    const rendered = typeof value === 'string' ? value : JSON.stringify(value);
    if (!rendered || rendered === '{}') continue;
    lines.push(`${key}: ${rendered}`);
  }
  if (typeof c.impactLevel === 'string' && c.impactLevel) {
    lines.push(`Impact: ${c.impactLevel}`);
  }
  return lines.join('\n');
}

export function classifyPermission(
  appSessionId: string,
  requestId: string,
  params: RequestPermissionRequestParams,
  sessionFolder?: string,
): PermissionRequest {
  const toolUses = effectivePermissionToolUses(params);
  const bundled = toolUses.length > 1;
  return {
    appSessionId,
    requestId,
    raw: params,
    canAlwaysAllow: !bundled && Boolean(permissionSignature(params)),
    ...(bundled
      ? classifyPermissionBundle(toolUses, sessionFolder)
      : classifyPermissionDetails(toolUses[0] ?? {}, sessionFolder)),
  };
}

function fileDiff(details: ConfirmationDetail, input: Record<string, unknown>): string | undefined {
  for (const source of [details, input]) {
    for (const value of [
      source.patchContent,
      source.patch,
      source.patchText,
      source.diff,
      source.fileDiff,
      source.input,
    ]) {
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  const firstString = (...values: unknown[]) => values.find((value) => typeof value === 'string');
  const before = firstString(details.oldContent, input.oldContent, details.old_str, input.old_str);
  const after = firstString(
    details.newContent,
    input.newContent,
    details.new_str,
    input.new_str,
    details.content,
    input.content,
  );
  const lines: string[] = [];
  if (before !== undefined) lines.push(`-${before.replaceAll('\n', '\n-')}`);
  if (after !== undefined) lines.push(`+${after.replaceAll('\n', '\n+')}`);
  return lines.join('\n') || undefined;
}

function classifyPermissionDetails(toolUse: Record<string, unknown>, sessionFolder?: string) {
  const c = confirmationDetails(toolUse);
  const type = typeof c.type === 'string' ? c.type : 'other';
  let title = 'Permission required';
  let detail = '';
  let diff: string | undefined;
  let plan: string | undefined;
  let options: string[] | undefined;
  let kind: PermissionKind = PERMISSION_KIND[type] ?? 'other';

  switch (type) {
    case 'exit_spec_mode':
      title = typeof c.title === 'string' ? c.title : 'Plan ready for review';
      plan = typeof c.plan === 'string' ? c.plan : '';
      detail = plan;
      options = Array.isArray(c.optionNames)
        ? c.optionNames.filter((name): name is string => typeof name === 'string')
        : undefined;
      kind = 'spec';
      break;
    case 'propose_mission':
      title = typeof c.title === 'string' ? c.title : 'Mission plan proposed';
      plan = typeof c.proposal === 'string' ? c.proposal : '';
      detail = plan;
      kind = 'mission_plan';
      break;
    case 'start_mission_run':
      title = 'Start mission run';
      detail = `Running missions: ${typeof c.runningMissionCount === 'number' ? String(c.runningMissionCount) : '0'}`;
      kind = 'other';
      break;
    case 'exec': {
      title = 'Run command';
      const fullCommand = typeof c.fullCommand === 'string' ? c.fullCommand : '';
      const command = typeof c.command === 'string' ? c.command : '';
      detail = fullCommand || command || JSON.stringify(c);
      break;
    }
    case 'edit':
    case 'create':
      diff = fileDiff(c, toolInput(toolUse));
      title = type === 'create' ? 'Create file' : 'Edit file';
      detail =
        (typeof c.filePath === 'string' ? c.filePath : '') ||
        (typeof c.fileName === 'string' ? c.fileName : '');
      break;
    case 'apply_patch':
      diff = fileDiff(c, toolInput(toolUse));
      title = 'Apply patch';
      detail =
        (typeof c.fileName === 'string' ? c.fileName : '') ||
        (typeof c.filePath === 'string' ? c.filePath : '');
      break;
    case 'mcp_tool': {
      const rawTool = typeof c.toolName === 'string' ? c.toolName : '';
      // MCP tools are namespaced as `server___tool`; split for a readable label.
      const [splitServer, splitTool] = rawTool.includes('___')
        ? [rawTool.slice(0, rawTool.indexOf('___')), rawTool.slice(rawTool.indexOf('___') + 3)]
        : ['', rawTool];
      const serverName =
        typeof c.serverName === 'string' && c.serverName ? c.serverName : splitServer;
      const toolName = splitTool;
      const input = toolInput(toolUse);
      const display = sessionsToolDisplay(serverName, toolName, input, sessionFolder);
      const droidexTitle = display?.title ?? automationToolDisplayTitle(serverName, toolName);
      if (droidexTitle) title = droidexTitle;
      else if (toolName && serverName) title = `${serverName} · ${toolName}`;
      else if (toolName) title = toolName;
      else if (serverName) title = `${serverName} tool`;
      else title = 'External tool';
      detail = display?.detail ?? mcpToolDetail(c, input);
      break;
    }
    default:
      detail = JSON.stringify(c);
  }

  return { kind, title, detail, plan, options, diff };
}

function confirmationDetails(toolUse: Record<string, unknown>): ConfirmationDetail {
  const details = toolUse.details;
  return details && typeof details === 'object' && !Array.isArray(details)
    ? (details as ConfirmationDetail)
    : {};
}

function toolInput(toolUse: Record<string, unknown>): Record<string, unknown> {
  const use = toolUse.toolUse;
  if (!use || typeof use !== 'object' || Array.isArray(use)) return {};
  const input = (use as Record<string, unknown>).input;
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

// One answer covers every tool in a bundle, so the card names them all and
// shows each one's own detail rather than presenting the first as the whole.
function classifyPermissionBundle(toolUses: Record<string, unknown>[], sessionFolder?: string) {
  const tools = toolUses.map((toolUse) => classifyPermissionDetails(toolUse, sessionFolder));
  const kind: PermissionKind = tools.every((tool) => tool.kind === tools[0].kind)
    ? tools[0].kind
    : 'other';
  return {
    kind,
    title: uniqueStrings(tools.map((tool) => tool.title)).join(', '),
    diff:
      tools
        .flatMap((tool) => (tool.diff ? [`${tool.detail || tool.title}\n${tool.diff}`] : []))
        .join('\n\n') || undefined,
    detail: tools
      .map((tool) => (tool.detail ? `${tool.title}\n${tool.detail}` : tool.title))
      .join('\n\n'),
  };
}

export function confirmationType(params: RequestPermissionRequestParams): string {
  const type = primaryConfirmation(params).type;
  return typeof type === 'string' ? type : 'other';
}

// Stable key identifying "the same action" so an app-level allowlist can honor
// "Always allow" even when the underlying agent does not persist the grant.
// An empty string means the request is not eligible for always-allow caching,
// as no bundle is: a grant keyed by one of its tools would let a later bundle
// carry other tools through under it. Nor is a call from a Droid script: the
// daemon reads "always" for a script as allowing every command of its impact.
export function permissionSignature(params: RequestPermissionRequestParams): string {
  if (params.toolUses.length > 1) return '';
  if (params.toolUses.some(({ details }) => details.type === ToolConfirmationType.Script))
    return '';
  const c = primaryConfirmation(params);
  const type = typeof c.type === 'string' ? c.type : 'other';
  switch (type) {
    case 'exec': {
      const fullCommand = typeof c.fullCommand === 'string' ? c.fullCommand : '';
      const command = typeof c.command === 'string' ? c.command : '';
      const concreteCommand = fullCommand || command;
      return concreteCommand ? `exec::${concreteCommand}` : '';
    }
    case 'mcp_tool':
      return mcpToolSignature(params, c);
    case 'edit':
    case 'create':
    case 'apply_patch': {
      // Scope file-write grants to the specific path so "Always allow" cannot
      // bypass prompts for unrelated files. No identifiable path => ineligible.
      const path =
        typeof c.filePath === 'string' && c.filePath
          ? c.filePath
          : typeof c.fileName === 'string' && c.fileName
            ? c.fileName
            : '';
      return path ? `${type}::${path}` : '';
    }
    default:
      return '';
  }
}

// An MCP grant covers the server and tool, narrowed for the tools whose one
// call must not authorize a different later one: a DROIDEX automation mutation
// by its arguments, session_send by the chat it messages.
function mcpToolSignature(params: RequestPermissionRequestParams, c: ConfirmationDetail): string {
  const serverName = typeof c.serverName === 'string' ? c.serverName : '';
  const toolName = typeof c.toolName === 'string' ? c.toolName : '';
  if (!toolName) return '';
  return mcpGrantSignature(serverName, toolName, primaryToolInput(params));
}
