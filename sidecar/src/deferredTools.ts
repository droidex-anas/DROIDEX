import {
  AUTOMATION_MCP_SERVER_NAME,
  normalizeMcpServerName,
} from './automations/permissionPolicy.js';
import { BOT_MCP_DESCRIPTION, BOT_MCP_SERVER_NAME } from './bot/botMcpServer.js';
import { BROWSER_MCP_SERVER_NAME } from './browser/browserMcpName.js';
import { CANVAS_MCP_SERVER_NAME } from './canvas/canvasMcpNames.js';
import { COMPUTER_USE_MCP_SERVER_NAME } from './computerUse/computerUsePolicy.js';
import { LIBRARY_MCP_SERVER_NAME } from './library/libraryMcpPolicy.js';
import { PROJECT_MCP_SERVER_NAME } from './projects/projectMcpPolicy.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';

/** All a model reads about a server whose tools it has not loaded yet. */
export const MCP_SERVER_DESCRIPTIONS = new Map([
  [
    AUTOMATION_MCP_SERVER_NAME,
    'DROIDEX automations: schedule a prompt or a recurring task, and list, change, pause, run now or remove scheduled ones.',
  ],
  [
    SESSIONS_MCP_SERVER_NAME,
    'DROIDEX app tools: start, list, read, message or stop ordinary sidebar chats, suggest a task to the user for later, request reports, check harness usage limits, and use the API keys, tokens and passwords the user saved in DROIDEX.',
  ],
  [
    CANVAS_MCP_SERVER_NAME,
    'DROIDEX Canvas: make exploration, comparison, and visualization interactive. Read the attached canvas and frame source, create, write, edit, view, arrange and remove frames, annotate the board, export and import images, read, save or apply design systems, and check the app’s code against its design system.',
  ],
  [
    PROJECT_MCP_SERVER_NAME,
    'DROIDEX Project: plan the goal, start and steer workers, check pull requests, set wakes, and ask or tell the user.',
  ],
  [
    BROWSER_MCP_SERVER_NAME,
    'DROIDEX browser: open, read, click, fill in and check web pages in the browser the user sees, and read what they picked in Design Mode. Use it, not a browser tool of your own, unless the user asks for that one.',
  ],
  [
    COMPUTER_USE_MCP_SERVER_NAME,
    "DROIDEX computer use: read, click and type in the user's Mac apps in the background. Use it, not osascript or a computer use tool of your own, unless the user asks for that one.",
  ],
  [
    LIBRARY_MCP_SERVER_NAME,
    "DROIDEX Library: the user's memory, shared by every harness, and their saved files. Remember what they ask you to, record facts you proved, correct or retire entries that are wrong, search memory, and save, search or read versioned artifacts. Use it, not memory files of your own.",
  ],
  [BOT_MCP_SERVER_NAME, BOT_MCP_DESCRIPTION],
]);

/** Tells the model about the tools on a harness that shows it no server's description. */
export function toolGuidance(servers: readonly { name: string; description: string }[]): string {
  return [
    "This chat runs inside DROIDEX, the user's desktop app for coding agents, and DROIDEX has given it these tools. They are available now; only their full definitions load when you look them up. Use them whenever the user asks about DROIDEX, its Library (memory & artifacts), chats, threads, projects, sidebar or automations, or wants a web page or an app on their Mac used:",
    ...servers.map(({ name, description }) => `- ${name}: ${description}`),
  ].join('\n');
}

/** The one tool a server lists on a harness that cannot defer tools itself. */
export const LOAD_TOOLS = 'load_tools';

/** Loading only shows the model tools it already has, so nobody is asked. */
export function shouldAutoApproveLoadTools(serverName: string, toolName: string): boolean {
  const name = normalizeMcpServerName(serverName);
  // Bot's server lists its tools itself, so load_tools there is some other server's.
  return (
    toolName === LOAD_TOOLS && name !== BOT_MCP_SERVER_NAME && MCP_SERVER_DESCRIPTIONS.has(name)
  );
}
