import { OUTSIDE_CHATS_SERVER, OUTSIDE_SECRETS_SERVER } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import { PROJECT_MCP_SERVER_NAME } from '../../projects/projectMcpPolicy.js';

const READ_PERMISSION = {
  '*': 'allow',
  '*.env': 'ask',
  '*.env.*': 'ask',
  '*.env.example': 'allow',
} as const;

const READ_ONLY_PERMISSIONS = {
  read: READ_PERMISSION,
  glob: 'allow',
  grep: 'allow',
  list: 'allow',
  question: 'allow',
  todowrite: 'allow',
} as const;

// OpenCode 1.18.30 deep-merges config keys in place. Every built-in key that
// can mutate, execute, delegate, or otherwise need DROIDEX approval must be
// present explicitly; a later user key would otherwise beat the wildcard.
// `task` is denied rather than asked because ACP child sessions never reach the
// parent session registry, so their permission requests cannot be answered.
const CONTROLLED_PERMISSIONS = {
  edit: 'ask',
  bash: 'ask',
  task: 'deny',
  webfetch: 'ask',
  websearch: 'ask',
  skill: 'ask',
  lsp: 'ask',
  execute: 'deny',
  doom_loop: 'ask',
  plan_enter: 'ask',
  plan_exit: 'ask',
  workflow_tool_approval: 'ask',
  external_directory: 'ask',
} as const;

const DENIED_SUBAGENT_PERMISSIONS = Object.fromEntries(
  Object.keys(CONTROLLED_PERMISSIONS).map((permission) => [permission, 'deny']),
);

// Agent-scoped rules are required: a user-level edit or wildcard rule is later
// than Plan mode's deny rules in OpenCode 1.18.30 and would replace them.
const BUILD_PERMISSION = {
  '*': 'ask',
  ...READ_ONLY_PERMISSIONS,
  ...CONTROLLED_PERMISSIONS,
} as const;

const PERMISSION_CONFIG = {
  default_agent: 'build',
  permission: BUILD_PERMISSION,
  agent: {
    build: {
      disable: false,
      hidden: false,
      permission: BUILD_PERMISSION,
    },
    plan: {
      disable: false,
      hidden: false,
      permission: {
        ...BUILD_PERMISSION,
        edit: 'deny',
      },
    },
    general: {
      permission: {
        '*': 'deny',
        ...READ_ONLY_PERMISSIONS,
        ...DENIED_SUBAGENT_PERMISSIONS,
      },
    },
  },
} as const;

// A Project lead works only through its Project server. OpenCode names that
// server's tools `<alias>_<tool>`, and the alias is the server name plus a suffix.
const LEAD_PERMISSION = { '*': 'deny', [`${PROJECT_MCP_SERVER_NAME}-*`]: 'allow' };

const LEAD_PERMISSION_CONFIG = {
  default_agent: 'build',
  permission: LEAD_PERMISSION,
  agent: {
    build: { disable: false, hidden: false, permission: LEAD_PERMISSION },
    plan: { permission: LEAD_PERMISSION },
    general: { permission: LEAD_PERMISSION },
  },
};

// A rescue agent reads the worktree and writes only through its Project tools.
const RESCUE_PERMISSION = {
  '*': 'deny',
  ...READ_ONLY_PERMISSIONS,
  edit: 'deny',
  bash: 'deny',
  [`${PROJECT_MCP_SERVER_NAME}-*`]: 'allow',
};

const RESCUE_PERMISSION_CONFIG = {
  default_agent: 'build',
  permission: RESCUE_PERMISSION,
  agent: {
    build: { disable: false, hidden: false, permission: RESCUE_PERMISSION },
    plan: { permission: RESCUE_PERMISSION },
    general: { permission: RESCUE_PERMISSION },
  },
};

const POLICY_CONFIG = {
  session: PERMISSION_CONFIG,
  projectLead: LEAD_PERMISSION_CONFIG,
  projectRescue: RESCUE_PERMISSION_CONFIG,
};

// The servers agents outside DROIDEX reach it through stay off in its own
// chats, wherever the user's OpenCode config defines them.
const OUTSIDE_SERVERS_OFF = {
  mcp: {
    [OUTSIDE_SECRETS_SERVER]: { enabled: false },
    [OUTSIDE_CHATS_SERVER]: { enabled: false },
  },
};

type JsonObject = Record<string, unknown>;

export type OpenCodePolicy = keyof typeof POLICY_CONFIG;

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

  const config = mergeJson(existingContent ?? {}, {
    ...POLICY_CONFIG[policy],
    ...OUTSIDE_SERVERS_OFF,
  });
  if (existingPermission)
    config.permission = mergeJson(
      isJsonObject(config.permission) ? config.permission : {},
      existingPermission,
    );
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
  // Permission rule order is significant. Override keys are inserted after
  // untouched base keys so the harness policy composes as the later ruleset.
  for (const [key, value] of Object.entries(override)) {
    const current = base[key];
    merged[key] = isJsonObject(current) && isJsonObject(value) ? mergeJson(current, value) : value;
  }
  return merged;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
