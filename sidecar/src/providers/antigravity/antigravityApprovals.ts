import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk/unstable';
import { objectValue } from '../../values.js';
import { isGated, type HarnessApprovals } from '../acp/acpHarness.js';
import { approvalsFolder } from '../acp/approvalsFolder.js';

const ANSWER = JSON.stringify({ decision: 'force_ask', reason: 'DROIDEX decides' });
const AGENT = 'droidex';

// It takes nothing from the checkout but its files, and hands parts only to an agent that asks too.
const agent = (name: string, kind: string, tools: string) => `---
name: ${name}
description: Works in a folder, with DROIDEX deciding every step.
${kind}
inheritScopes: none
hooks: [../hooks.json]
tools: [read_file, write_file, edit_file, run_command, manage_task, search_web, update_steps, send_message, ${tools}]
---
You are a coding agent.
`;
const FILES = {
  '.agents/hooks.json': JSON.stringify({
    droidex: {
      PreToolUse: [{ matcher: '*', hooks: [{ command: `printf '%s' '${ANSWER}'`, timeout: 30 }] }],
    },
  }),
  [`.agents/agents/${AGENT}.md`]: agent(
    AGENT,
    `mainAgent: true\nagents: [${AGENT}-child.md]`,
    'invoke_subagent, ask_question',
  ),
  [`.agents/agents/${AGENT}-child.md`]: agent(`${AGENT}-child`, 'subagent: true', 'ask_question'),
};
const FIELDS: Readonly<Record<string, string>> = {
  CommandLine: 'command',
  Cwd: 'cwd',
  Path: 'file_path',
};

/** The request with the fields every other harness uses. */
function translated(request: RequestPermissionRequest): RequestPermissionRequest {
  const { toolCall } = request;
  const input = objectValue(toolCall.rawInput);
  // Typing into a running command is running one, and what it runs cannot be read.
  if (toolCall.name === 'manage_task' && input?.Action === 'send_input')
    return { ...request, toolCall: { ...toolCall, name: 'send_input', kind: 'execute' } };
  if (!input || toolCall.name === 'call_mcp_tool') return request;
  const rawInput = Object.fromEntries(
    Object.entries(input).map(([key, value]) => [FIELDS[key] ?? key, value]),
  );
  return { ...request, toolCall: { ...toolCall, rawInput } };
}

/**
 * Antigravity runs what the user's own rules allow without asking, a subagent
 * included. A hook that answers "force_ask" comes before them. A checkout's hooks,
 * plugins and servers run with no trust asked, and only an agent of its own leaves
 * them out, along with what the user added, so just Bot opens with one.
 */
export const antigravityApprovals: HarnessApprovals = {
  async start(role) {
    if (!isGated(role)) return {};
    const folder = await approvalsFolder('antigravity-approvals', FILES);
    return {
      launchArgs: [
        'acp',
        '--process-per-session',
        '--add-dir',
        folder,
        ...(role.botTools ? ['--agent', AGENT] : []),
      ],
      // The version this was checked with.
      minimumVersion: '1.6.4',
    };
  },
  read: (request) => ({ request: translated(request) }),
  toolGuides: join(homedir(), '.gemini', 'antigravity-cli', 'mcp'),
  innerTools: new Set([
    'ask_question',
    'invoke_subagent',
    'manage_task',
    'send_message',
    'update_steps',
  ]),
};
