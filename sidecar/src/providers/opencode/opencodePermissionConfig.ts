import { OUTSIDE_CHATS_SERVER, OUTSIDE_SECRETS_SERVER } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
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

const readOnly = ['read', 'glob', 'grep', 'list'].map((action) => rule(action, 'allow'));
const sessionReads = [
  ...readOnly,
  rule('read', 'ask', '*.env'),
  rule('read', 'ask', '*.env.*'),
  rule('read', 'allow', '*.env.example'),
  rule('question', 'allow'),
  rule('todowrite', 'allow'),
];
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

// The servers agents outside DROIDEX reach it through stay off in its own
// chats, wherever the user's OpenCode config defines them.
const OUTSIDE_SERVERS_OFF = {
  mcp: {
    [OUTSIDE_SECRETS_SERVER]: { enabled: false },
    [OUTSIDE_CHATS_SERVER]: { enabled: false },
  },
};

type JsonObject = Record<string, unknown>;

export type OpenCodePolicy = keyof typeof policies;

/** The environment to hand an OpenCode ACP process. */
export function openCodeEnvironment(
  base: NodeJS.ProcessEnv = process.env,
  policy: OpenCodePolicy = 'session',
  extraEnv?: Readonly<Record<string, string>>,
): Record<string, string> {
  const inherited = childEnv(base);
  const existingContent = parseJsonObject(inherited.OPENCODE_CONFIG_CONTENT);
  const existingPermission = parsePermission(inherited.OPENCODE_PERMISSION);
  const env = { ...inherited, ...extraEnv };
  delete env.OPENCODE_PERMISSION;

  const config = mergeJson(existingContent ?? {}, OUTSIDE_SERVERS_OFF);
  config.default_agent = 'build';
  const rules = policies[policy];
  // OpenCode takes the last matching rule. Inherited grants cannot widen the policy.
  config.permissions = [
    ...inheritedRules(config.permissions),
    ...inheritedRules(existingPermission),
    ...rules,
  ];
  delete config.permission;
  const agents = mergeJson(
    isJsonObject(config.agent) ? config.agent : {},
    isJsonObject(config.agents) ? config.agents : {},
  );
  delete config.agent;
  for (const name of ['build', 'plan', 'general']) {
    const agent = isJsonObject(agents[name]) ? agents[name] : {};
    let permissions = rules;
    if (policy === 'session' && name === 'plan') permissions = [...rules, rule('edit', 'deny')];
    if (policy === 'session' && name === 'general')
      permissions = [rule('*', 'deny'), ...sessionReads];
    delete agent.permission;
    agents[name] = {
      ...agent,
      ...(name === 'general' ? {} : { disable: false, hidden: false }),
      permissions: [...inheritedRules(agent.permissions), ...permissions],
    };
  }
  config.agents = agents;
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
