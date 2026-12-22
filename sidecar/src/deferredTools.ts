import { normalizeMcpServerName } from './automations/permissionPolicy.js';
import { BROWSER_MCP_SERVER_NAME } from './browser/browserMcpName.js';
import { CANVAS_MCP_SERVER_NAME } from './canvas/canvasMcpNames.js';
import { COMPUTER_USE_MCP_SERVER_NAME } from './computerUse/computerUsePolicy.js';
import { LIBRARY_MCP_SERVER_NAME } from './library/libraryMcpPolicy.js';
import { PROJECT_MCP_SERVER_NAME } from './projects/projectMcpPolicy.js';
import { SESSIONS_MCP_SERVER_NAME } from './sessionsMcpPolicy.js';

/** All a model reads about a server whose tools it has not loaded yet. */
export const MCP_SERVER_DESCRIPTIONS = new Map([
  [
    SESSIONS_MCP_SERVER_NAME,
    'DROIDEX app tools: start, list, read, message or stop ordinary sidebar chats, request reports and check harness usage limits.',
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
    'DROIDEX browser: open, read, click, fill in and check web pages in the browser the user sees, and read what they picked in Design Mode.',
  ],
  [
    COMPUTER_USE_MCP_SERVER_NAME,
    "DROIDEX computer use: read, click and type in the user's Mac apps in the background, in place of osascript.",
  ],
  [
    LIBRARY_MCP_SERVER_NAME,
    'DROIDEX Library: search and read shared memory across harnesses, record verified facts, propose standing rules, and save, search, or read versioned artifacts.',
  ],
]);

/** The one tool a server lists on a harness that cannot defer tools itself. */
export const LOAD_TOOLS = 'load_tools';

/** Loading only shows the model tools it already has, so nobody is asked. */
export function shouldAutoApproveLoadTools(serverName: string, toolName: string): boolean {
  return toolName === LOAD_TOOLS && MCP_SERVER_DESCRIPTIONS.has(normalizeMcpServerName(serverName));
}
