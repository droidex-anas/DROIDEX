import { connectorServerName } from '@droidex/protocol';

import {
  AUTOMATION_MCP_SERVER_NAME,
  normalizeMcpServerName,
} from './automations/permissionPolicy.js';
import { MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { PROJECT_MCP_SERVER_NAME, PROJECT_ROLE_DESCRIPTIONS } from './projects/projectMcpPolicy.js';
import type { StartedLocalMcpResources } from './SessionLifecycle.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';
import { SIMULATOR_MCP_SERVER_NAME, SIMULATOR_RUN_TOOL } from './simulator/simulatorPolicy.js';

const INTRO =
  "This chat runs inside DROIDEX, the user's desktop app for coding agents, and DROIDEX has given it these tools. They are available now; only their full definitions load when you look them up. Use them whenever the user asks about DROIDEX or for something they cover:";
const LOOK_UP =
  '- Look a tool up before you say you do not have it. If it is not there or its server failed, tell the user which one instead of working around it in the shell.';

/** What the guide says of one server beyond its description. */
export const SERVER_RULES = new Map([
  [
    SESSIONS_MCP_SERVER_NAME,
    `- Start a chat with session_start, not with a subagent of your own, when the user asks for a chat or an agent, names another harness or model, or wants a second opinion or a review by another model. If a teammate in session_list fits, start it with teammate. Choose a harness or model other than yours for that review; check_limits shows which are signed in and have room.
- Your own subagents are for quick helper work inside this turn that the user did not ask for.
- To get a chat's result, start it with report_back: true, say it is running and end your turn. The report comes to you as a message. Never wait for it with session_read, sleep or a loop.
- A chat that another chat started cannot start more, but a teammate can start ordinary ones. Do its task and end with a clear reply, which is the report.`,
  ],
  [
    AUTOMATION_MCP_SERVER_NAME,
    '- For work at a set time or on repeat, use the automation tools, not cron or a loop.',
  ],
  [
    SIMULATOR_MCP_SERVER_NAME,
    `- To build, run or look at the user's iOS app, call ${SIMULATOR_RUN_TOOL} right away, not xcodebuild first: it builds the app and opens it where the user sees it. xcodebuild is for what it cannot do, such as unit tests or an archive.`,
  ],
]);

const CONNECTOR_PREFIX = connectorServerName('');
const NAMED_CONNECTORS = 6;

/** One line however many services are connected: each server describes itself. */
function connectorLine(names: readonly string[]): string[] {
  if (!names.length) return [];
  const more = names.length > NAMED_CONNECTORS ? ' and more' : '';
  return [
    `- ${names.slice(0, NAMED_CONNECTORS).join(', ')}${more}: services the user connected. Reading runs; for a change DROIDEX asks the user itself, so just call the tool.`,
  ];
}

/**
 * What a chat is told of the DROIDEX tools it has, the same on every harness.
 * It is written from the servers the chat was given, after the switched-off ones
 * were taken out, so it never names a tool the chat lacks. A harness only has to
 * pass `systemPromptAppend` on to its model.
 */
export function toolGuide({
  inAppServers = [],
  ownedMcpServerNames = [],
  projectRole,
  botTools,
}: Pick<
  StartedLocalMcpResources,
  'inAppServers' | 'ownedMcpServerNames' | 'projectRole' | 'botTools'
>): string | undefined {
  const given = new Set(
    [...inAppServers.map(({ name }) => name), ...ownedMcpServerNames].map(normalizeMcpServerName),
  );
  const servers = [...MCP_SERVER_DESCRIPTIONS]
    .filter(([name]) => given.has(name))
    .map(([name, about]) => {
      const isProject = projectRole && name === PROJECT_MCP_SERVER_NAME;
      const forRole = isProject ? PROJECT_ROLE_DESCRIPTIONS[projectRole] : undefined;
      return { name, description: forRole ?? about };
    });
  const connected = [...given].filter(
    (name) => name.startsWith(CONNECTOR_PREFIX) && !MCP_SERVER_DESCRIPTIONS.has(name),
  );
  if (!servers.length && !connected.length) return undefined;
  const lines = servers.map(({ name, description }) => `- ${name}: ${description}`);
  const directory = [INTRO, ...lines, ...connectorLine(connected)].join('\n');
  // Bot's own guide says how it works with other agents.
  if (botTools) return directory;
  if (projectRole) return `${directory}\n\n${LOOK_UP}`;
  const rules = [
    LOOK_UP,
    ...servers.map(({ name }) => SERVER_RULES.get(name)),
    '- Explaining, writing or searching code needs none of these tools.',
  ];
  return `${directory}\n\nHow to use them:\n${rules.filter(Boolean).join('\n')}`;
}

const OPEN = '<droidex-guidance>';
const CLOSE = '</droidex-guidance>';
const TAGGED = new RegExp(`${OPEN}[^]*?${CLOSE}`, 'g');
export const paragraphs = (text: string) => text.split(/\n{2,}/).filter((part) => part.trim());

/** The list of servers in a guidance text, if it has one. */
export const toolDirectory = (guidance: string): string | undefined =>
  paragraphs(guidance).find((part) => part.startsWith(INTRO));

/** Said where an earlier list stays in the conversation and cannot be taken back. */
export const currentToolsNote = (hasTools: boolean): string =>
  hasTools
    ? 'These are the DROIDEX tools this chat has now. The list replaces any earlier one, and a tool it leaves out is no longer available here.'
    : 'This chat has no DROIDEX tools now. Disregard any you were told about earlier.';

/** All a chat is told at one launch, marked so that the next launch can replace it. */
export function launchGuidance(...parts: (string | undefined)[]): string | undefined {
  const told = parts.filter(Boolean);
  return told.length ? [OPEN, ...told, CLOSE].join('\n\n') : undefined;
}

/** What a session is opened with to know its memory, its tools and its role. */
export function withGuidance(memoryHeader: string | undefined, mcp: StartedLocalMcpResources) {
  const systemPromptAppend = launchGuidance(memoryHeader, toolGuide(mcp), mcp.guidance);
  const { editableGuidance } = mcp;
  return { ...(systemPromptAppend && { systemPromptAppend }), memoryHeader, editableGuidance };
}

export const withoutLaunchGuidance = (text: string) => text.replace(TAGGED, '');

/**
 * Puts new guidance in the text a stored chat already carries, saying nothing twice.
 * What an earlier launch said gives way, since the chat's tools and memory may have changed.
 */
export function mergeGuidance(told: string, guidance: string): string {
  const said = new Set(paragraphs(guidance));
  const kept = paragraphs(withoutLaunchGuidance(told)).filter((part) => !said.has(part));
  return [...kept, guidance].filter(Boolean).join('\n\n');
}
