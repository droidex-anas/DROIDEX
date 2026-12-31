import {
  CONNECTOR_PRESETS,
  connectorServerName,
  type McpServerInfo,
  type SkillInfo,
  type Teammate,
} from '@droidex/protocol';

const SCHEME = 'droidex://';
const CONNECTOR_SCHEME = `${SCHEME}connector/`;
const TEAMMATE_SCHEME = `${SCHEME}teammate/`;

function appTool(name: string, description: string, path = name): SkillInfo {
  return {
    // A row has to name a harness, but every harness has these tools.
    provider: 'droid',
    kind: 'plugin',
    name,
    displayName: name,
    description,
    execution: 'client',
    location: 'builtin',
    filePath: `${SCHEME}${path}`,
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

export const connectorPreset = (serverName: string) =>
  CONNECTOR_PRESETS.find(({ id }) => connectorServerName(id) === serverName);

/** Whose icon a server has. The service's own site has it, not its MCP address. */
export const connectorHost = ({ name, host }: Pick<McpServerInfo, 'name' | 'host'>) =>
  connectorPreset(name)?.host ?? host?.replace(/^mcp\.(?=[^.]+\.)/, '');

/** A service or server the user added, tagged in a prompt the way DROIDEX's own tools are. */
export function connectorTag(
  { name: serverName, label, host }: Pick<McpServerInfo, 'name' | 'label' | 'host'>,
  description = 'Use this connected service',
): SkillInfo {
  const name = plainName(label ?? '') || serverName.charAt(0).toUpperCase() + serverName.slice(1);
  const iconHost = connectorHost({ name: serverName, host });
  return {
    ...appTool(name, description, `connector/${serverName}`),
    ...(iconHost ? { icon: { host: iconHost } } : {}),
  };
}

/** The MCP server a connector's tag stands for. */
export function taggedConnector({ filePath }: SkillInfo): string | null {
  return filePath.startsWith(CONNECTOR_SCHEME) ? filePath.slice(CONNECTOR_SCHEME.length) : null;
}

/** A saved teammate, tagged in a prompt so that the agent passes the words on to it. */
export function teammateTag({ name, about }: Pick<Teammate, 'name' | 'about'>): SkillInfo {
  return appTool(name, about, `teammate/${name}`);
}

/** The name of the teammate a tag stands for. */
export function taggedTeammate({ filePath }: SkillInfo): string | null {
  return filePath.startsWith(TEAMMATE_SCHEME) ? filePath.slice(TEAMMATE_SCHEME.length) : null;
}

const plainName = (label: string) => label.replace(/["'`@\s]+/g, ' ').trim();

// What a tag tells the agent. It names the MCP server because a model that has
// not loaded the tools knows them by nothing else. It stays free of quotes, `@`
// and line breaks, which would stop the sidecar from reading an app permission
// in the same message.
function requestFor(row: SkillInfo): string {
  if (taggedTeammate(row) !== null)
    return `Message for the teammate ${row.name} (session_send with sessionId ${row.name}, not a chat id).`;
  const connector = taggedConnector(row);
  if (connector === null) {
    return `Use the DROIDEX ${row.name} tools (droidex-${row.name.toLowerCase()}) for this.`;
  }
  // The sent message is all there is to draw the tag from later, its icon included.
  const host =
    row.icon && 'host' in row.icon && !connectorPreset(connector) ? row.icon.host : undefined;
  return `Use the connected ${row.name} tools (${connector}${host ? `, ${host}` : ''}) for this.`;
}
const CONNECTOR_REQUEST =
  /^Use the connected (.+?) tools \(([\w.-]+)(?:, ([\w.-]+))?\) for this\.\s*/;
const TEAMMATE_REQUEST = /^Message for the teammate (\S+) \([^)]*\)\.\s*/;

// A harness reads a command only at the start of a prompt, so a request follows it.
function splitCommand(text: string): [command: string, rest: string] {
  const command = /^\/[a-z][\w:-]*(?:\s+|$)/i.exec(text)?.[0] ?? '';
  return [command, text.slice(command.length)];
}

/** Writes the tagged tools into the prompt, for any harness to read. */
export function promptTextWithTools(text: string, rows: SkillInfo[]): string {
  const own = APP_TOOLS.filter(({ filePath }) => rows.some((row) => row.filePath === filePath));
  const connectors = rows.filter((row) => taggedConnector(row) !== null);
  const teammates = rows.filter((row) => taggedTeammate(row) !== null);
  const requests = [...own, ...connectors, ...teammates].map(requestFor);
  if (requests.length === 0) return text;
  const [command, rest] = splitCommand(text);
  return [command.trim(), ...requests, rest].filter(Boolean).join(' ');
}

/** Takes the tags back out: the user's own words, the tools they tagged and the teammates their words name. */
export function promptTools(text: string): {
  text: string;
  tools: SkillInfo[];
  teammates: string[];
} {
  const [command, words] = splitCommand(text);
  let rest = words;
  const tools = APP_TOOLS.filter((tool) => {
    const request = requestFor(tool);
    if (!rest.startsWith(request)) return false;
    rest = rest.slice(request.length).trimStart();
    return true;
  });
  const teammates: string[] = [];
  const take = (request: RegExp, add: (found: RegExpExecArray) => unknown) => {
    for (let found = request.exec(rest); found; found = request.exec(rest)) {
      add(found);
      rest = rest.slice(found[0].length);
    }
  };
  take(CONNECTOR_REQUEST, ([, label, name, host]) =>
    tools.push(connectorTag({ label, name, host })),
  );
  take(TEAMMATE_REQUEST, ([, name]) => teammates.push(name));
  return { text: rest === words ? text : command + rest, tools, teammates };
}
