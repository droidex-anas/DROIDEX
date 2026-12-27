import { OUTSIDE_CHATS_SERVER, OUTSIDE_SECRETS_SERVER } from '@droidex/protocol';
import { BOT_AGENT_SERVERS, BOT_MCP_SERVER_NAME } from '../../bot/botMcpServer.js';
import { childEnv } from '../../childEnv.js';
import { openCodeServers } from './opencodeMcpServers.js';
import { mcpSwitches } from '../../mcpSwitches.js';
import { skillSwitches } from '../../skills/skillSwitches.js';
import { PROJECT_MCP_SERVER_NAME } from '../../projects/projectMcpPolicy.js';

type Effect = 'allow' | 'ask' | 'deny';
interface Rule {
  action: string;
  resource: string;
  effect: Effect;
}

function rule(action: string, effect: Effect, resource = '*'): Rule {
  return { action, resource, effect };
}

const readOnly = [
  ...['read', 'glob', 'grep', 'list'].map((action) => rule(action, 'allow')),
  rule('read', 'ask', '*.env'),
  rule('read', 'ask', '*.env.*'),
  rule('read', 'allow', '*.env.example'),
];
const sessionReads = [...readOnly, rule('question', 'allow'), rule('todowrite', 'allow')];
// ACP child sessions cannot ask DROIDEX for approval.
const session = [
  rule('*', 'ask'),
  ...sessionReads,
  rule('task', 'deny'),
  rule('subagent', 'deny'),
  rule('execute', 'deny'),
];
const projectTools = rule(`${PROJECT_MCP_SERVER_NAME}-*`, 'allow');
const policies = {
  session,
  projectLead: [rule('*', 'deny'), projectTools],
  projectRescue: [rule('*', 'deny'), ...readOnly, projectTools],
  botReader: [
    rule('*', 'deny'),
    ...readOnly,
    rule('webfetch', 'allow'),
    rule('websearch', 'allow'),
    rule(`${BOT_MCP_SERVER_NAME}-*`, 'allow'),
    // These act, so DROIDEX hears of each call and can end them with the turn.
    ...BOT_AGENT_SERVERS.map((name) => rule(`${name}-*`, 'ask')),
  ],
  question: [rule('*', 'deny')],
};

function effect(value: unknown): value is Effect {
  return value === 'allow' || value === 'ask' || value === 'deny';
}

function inheritedRules(value: unknown): Rule[] {
  if (Array.isArray(value))
    return value.flatMap((entry: unknown) =>
      isJsonObject(entry) &&
      typeof entry.action === 'string' &&
      typeof entry.resource === 'string' &&
      effect(entry.effect)
        ? [rule(entry.action, entry.effect, entry.resource)]
        : [],
    );
  if (effect(value)) return [rule('*', value)];
  if (!isJsonObject(value)) return [];
  return Object.entries(value).flatMap(([action, resources]) => {
    if (effect(resources)) return [rule(action, resources)];
    if (!isJsonObject(resources)) return [];
    return Object.entries(resources).flatMap(([resource, permission]) =>
      effect(permission) ? [rule(action, permission, resource)] : [],
    );
  });
}

const SESSION_CONFIG = {
  // OpenCode's todowrite tool is off unless asked for; its list is the plan card.
  experimental: { todo: true },
};

type JsonObject = Record<string, unknown>;

export type OpenCodePolicy = keyof typeof policies;

// Remove this serializer when OpenCode 1.x CLI support ends. Its deep merge
// keeps explicit built-in grants ahead of a wildcard unless we overwrite them.
function v1Permissions(rules: Rule[], inherited: unknown) {
  const fallback = rules[0].effect;
  const actions = isJsonObject(inherited) ? Object.keys(inherited) : [];
  const permissions: JsonObject = {
    '*': fallback,
    ...Object.fromEntries(actions.map((action) => [action, fallback])),
    edit: fallback,
    bash: fallback,
    webfetch: fallback,
    websearch: fallback,
    skill: fallback,
    lsp: fallback,
    doom_loop: fallback,
    plan_enter: fallback,
    plan_exit: fallback,
    workflow_tool_approval: fallback,
    external_directory: fallback,
    task: 'deny',
    subagent: 'deny',
    execute: 'deny',
  };
  for (const { action, resource, effect } of rules) {
    if (action === 'read' || action === 'skill') {
      const known = permissions[action];
      permissions[action] = {
        ...(isJsonObject(known) ? known : { '*': known ?? fallback }),
        [resource]: effect,
      };
    } else permissions[action] = effect;
  }
  return permissions;
}

/**
 * Turns off the servers agents outside DROIDEX reach it through, and the ones
 * switched off for OpenCode, wherever the user's config defines them. OpenCode
 * 1.x merges a lone flag into the entry it knows. Later versions ignore an
 * incomplete entry, so there a whole one takes its place.
 */
function serversOff(
  inherited: unknown,
  v1: boolean,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): JsonObject {
  const servers: JsonObject = isJsonObject(inherited) ? { ...inherited } : {};
  const names = [
    OUTSIDE_SECRETS_SERVER,
    OUTSIDE_CHATS_SERVER,
    ...mcpSwitches.offFor('opencode', () => openCodeServers(cwd, env)).map(({ name }) => name),
  ];
  for (const name of names) {
    const known = servers[name];
    servers[name] = v1
      ? { ...(isJsonObject(known) ? known : {}), enabled: false }
      : { type: 'local', command: ['true'], enabled: false };
  }
  return servers;
}

/** The environment to hand an OpenCode ACP process. */
export function openCodeEnvironment(
  base: NodeJS.ProcessEnv = process.env,
  policy: OpenCodePolicy = 'session',
  extraEnv?: Readonly<Record<string, string>>,
  version?: string,
  { instructions, cwd }: { instructions?: string; cwd?: string } = {},
): Record<string, string> {
  const inherited = childEnv(base);
  const existingContent = parseJsonObject(inherited.OPENCODE_CONFIG_CONTENT);
  const existingPermission = parsePermission(inherited.OPENCODE_PERMISSION);
  const env = { ...inherited, ...extraEnv };
  delete env.OPENCODE_PERMISSION;

  const config = mergeJson(existingContent ?? {}, SESSION_CONFIG);
  config.default_agent = 'build';
  // OpenCode leaves a skill it may not load out of the list the model gets.
  const skillsOff = skillSwitches
    .offFor('opencode', cwd)
    .map((name) => rule('skill', 'deny', name));
  const rules = [...policies[policy], ...skillsOff];
  const v1 = /^[01]\.\d+\.\d+/.test(version ?? '');
  const mcp = config.mcp;
  config.mcp =
    !v1 && isJsonObject(mcp) && isJsonObject(mcp.servers)
      ? { ...mcp, servers: serversOff(mcp.servers, v1, inherited, cwd) }
      : serversOff(mcp, v1, inherited, cwd);
  const agentKey = v1 ? 'agent' : 'agents';
  if (v1) {
    delete config.permissions;
    delete config.agents;
    config.permission = v1Permissions(rules, config.permission);
  } else {
    delete config.permission;
    delete config.agent;
    // OpenCode takes the last matching rule. Inherited grants cannot widen the policy.
    config.permissions = [
      ...inheritedRules(config.permissions),
      ...inheritedRules(existingPermission),
      ...rules,
    ];
  }
  const agents = isJsonObject(config[agentKey]) ? config[agentKey] : {};
  for (const name of ['build', 'plan', 'general']) {
    const agent = isJsonObject(agents[name]) ? agents[name] : {};
    let permissions = rules;
    if (policy === 'session' && name === 'plan') permissions = [...rules, rule('edit', 'deny')];
    if (policy === 'session' && name === 'general')
      permissions = [rule('*', 'deny'), ...sessionReads];
    if (v1) {
      delete agent.permissions;
      delete agent.disabled;
      agent.permission = v1Permissions(permissions, agent.permission);
    } else {
      delete agent.permission;
      delete agent.disable;
      agent.permissions = [...inheritedRules(agent.permissions), ...permissions];
    }
    if (instructions) agent[v1 ? 'prompt' : 'system'] = instructions;
    if (name !== 'general') {
      agent[v1 ? 'disable' : 'disabled'] = false;
      agent.hidden = false;
    }
    agents[name] = agent;
  }
  // A question's session is deleted, so naming it would be a second request for nothing.
  if (policy === 'question') agents.title = { [v1 ? 'disable' : 'disabled']: true };
  config[agentKey] = agents;
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  return env;
}

function parsePermission(text: string | undefined): JsonObject | undefined {
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'string') return { '*': parsed };
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseJsonObject(text: string | undefined): JsonObject | undefined {
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    // OpenCode accepts JSONC here, but env-supplied JSONC cannot be merged
    // without a parser dependency; do not let it replace enforcement.
    return undefined;
  }
}

function mergeJson(base: JsonObject, override: JsonObject): JsonObject {
  const merged: JsonObject = {};
  for (const [key, value] of Object.entries(base))
    if (!Object.hasOwn(override, key)) merged[key] = value;
  for (const [key, value] of Object.entries(override)) {
    const current = base[key];
    merged[key] = isJsonObject(current) && isJsonObject(value) ? mergeJson(current, value) : value;
  }
  return merged;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
