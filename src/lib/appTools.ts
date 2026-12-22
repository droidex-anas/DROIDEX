import type { SkillInfo } from '@droidex/protocol';

const SCHEME = 'droidex://';

function appTool(name: string, description: string): SkillInfo {
  return {
    // A row has to name a harness, but every harness has these tools.
    provider: 'droid',
    kind: 'plugin',
    name,
    description,
    execution: 'client',
    location: 'builtin',
    filePath: `${SCHEME}${name}`,
  };
}

/** DROIDEX's own tools, tagged in a prompt the way a harness's plugins are. */
export const APP_TOOLS: SkillInfo[] = [
  appTool('Computer', 'Use the apps on your Mac'),
  appTool('Browser', 'Use web pages in the DROIDEX browser'),
  appTool('Canvas', 'Draw and edit frames on the canvas'),
  appTool('Library', 'Search and save memory and artifacts'),
  appTool('Automations', 'Schedule prompts and recurring tasks'),
];

export function isAppTool(row: SkillInfo): boolean {
  return row.filePath.startsWith(SCHEME);
}

// What a tag tells the agent. It names the MCP server because a model that has
// not loaded the tools knows them by nothing else. It stays free of quotes, `@`
// and line breaks, which would stop the sidecar from reading an app permission
// in the same message.
function requestFor(name: string): string {
  return `Use the DROIDEX ${name} tools (droidex-${name.toLowerCase()}) for this.`;
}

// A harness reads a command only at the start of a prompt, so a request follows it.
function splitCommand(text: string): [command: string, rest: string] {
  const command = /^\/[a-z][\w:-]*(?:\s+|$)/i.exec(text)?.[0] ?? '';
  return [command, text.slice(command.length)];
}

/** Writes the tagged tools into the prompt, for any harness to read. */
export function promptTextWithTools(text: string, rows: SkillInfo[]): string {
  const requests = APP_TOOLS.filter(({ filePath }) =>
    rows.some((row) => row.filePath === filePath),
  ).map(({ name }) => requestFor(name));
  if (requests.length === 0) return text;
  const [command, rest] = splitCommand(text);
  return [command.trim(), ...requests, rest].filter(Boolean).join(' ');
}

/** Takes the tags back out: the user's own words and the tools they tagged. */
export function promptTools(text: string): { text: string; tools: SkillInfo[] } {
  const [command, words] = splitCommand(text);
  let rest = words;
  const tools = APP_TOOLS.filter(({ name }) => {
    const request = requestFor(name);
    if (!rest.startsWith(request)) return false;
    rest = rest.slice(request.length).trimStart();
    return true;
  });
  return { text: tools.length > 0 ? command + rest : text, tools };
}
