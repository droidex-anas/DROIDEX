import {
  CONNECTOR_PRESETS,
  connectorServerName,
  type McpServerInfo,
  type SkillInfo,
} from '@droidex/protocol';

const SCHEME = 'droidex://';
const CONNECTOR_SCHEME = `${SCHEME}connector/`;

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

export const connectorPreset = (serverName: string) =>
  CONNECTOR_PRESETS.find(({ id }) => connectorServerName(id) === serverName);

/** Whose icon a server has. The service's own site has it, not its MCP address. */
export const connectorHost = ({ name, host }: Pick<McpServerInfo, 'name' | 'host'>) =>
  connectorPreset(name)?.host ?? host?.replace(/^mcp\.(?=[^.]+\.)/, '');

/** A service or server the user added, tagged in a prompt the way DROIDEX's own tools are. */
export function connectorTag({
  name: serverName,
  label,
  host,
  ...standing
}: Pick<McpServerInfo, 'name' | 'label' | 'host'> & Partial<ServiceStanding>): SkillInfo {
  const name = plainName(label ?? '') || serverName.charAt(0).toUpperCase() + serverName.slice(1);
  const iconHost = connectorHost({ name: serverName, host });
  return {
    ...appTool(name, aboutService(standing)),
    displayName: name,
    filePath: `${CONNECTOR_SCHEME}${serverName}`,
    ...(iconHost ? { icon: { host: iconHost } } : {}),
  };
}

type ServiceStanding = Pick<McpServerInfo, 'owner' | 'status' | 'requiresAuth' | 'error'>;

function aboutService({ owner, status, requiresAuth, error }: Partial<ServiceStanding>): string {
  if (status === 'failed') return error ?? 'It did not start in this chat';
  if (requiresAuth)
    return status === 'disconnected'
      ? 'Sign in to use it'
      : 'Works if you signed in to it in Droid';
  if (owner === 'shared') return 'Use this server you added';
  return status === 'unchecked'
    ? 'Works if you connected it before this chat began'
    : 'Use this connected service';
}

/** Whether a server's name can stand in a prompt and be read back out of it. */
export const isTaggable = ({ name }: Pick<McpServerInfo, 'name'>) => /^[\w.-]+$/.test(name);

/** The MCP server a connector's tag stands for. */
export function taggedConnector({ filePath }: SkillInfo): string | null {
  return filePath.startsWith(CONNECTOR_SCHEME) ? filePath.slice(CONNECTOR_SCHEME.length) : null;
}

const plainName = (label: string) => label.replace(/["'`@\s]+/g, ' ').trim();

// What a tag tells the agent. It names the MCP server because a model that has
// not loaded the tools knows them by nothing else. It stays free of quotes, `@`
// and line breaks, which would stop the sidecar from reading an app permission
// in the same message.
function requestFor(row: SkillInfo): string {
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

// A harness reads a command only at the start of a prompt, so a request follows it.
function splitCommand(text: string): [command: string, rest: string] {
  const command = /^\/[a-z][\w:-]*(?:\s+|$)/i.exec(text)?.[0] ?? '';
  return [command, text.slice(command.length)];
}

/** Writes the tagged tools into the prompt, for any harness to read. */
export function promptTextWithTools(text: string, rows: SkillInfo[]): string {
  const own = APP_TOOLS.filter(({ filePath }) => rows.some((row) => row.filePath === filePath));
  const requests = [...own, ...rows.filter((row) => taggedConnector(row) !== null)].map(requestFor);
  if (requests.length === 0) return text;
  const [command, rest] = splitCommand(text);
  return [command.trim(), ...requests, rest].filter(Boolean).join(' ');
}

/** Takes the tags back out: the user's own words and the tools they tagged. */
export function promptTools(text: string): { text: string; tools: SkillInfo[] } {
  const [command, words] = splitCommand(text);
  let rest = words;
  const tools = APP_TOOLS.filter((tool) => {
    const request = requestFor(tool);
    if (!rest.startsWith(request)) return false;
    rest = rest.slice(request.length).trimStart();
    return true;
  });
  for (let tag = CONNECTOR_REQUEST.exec(rest); tag; tag = CONNECTOR_REQUEST.exec(rest)) {
    tools.push(connectorTag({ label: tag[1], name: tag[2], host: tag[3] }));
    rest = rest.slice(tag[0].length);
  }
  return { text: tools.length > 0 ? command + rest : text, tools };
}
