import {
  BOT_TOOL_ROLES,
  type Autonomy,
  type BotChildKind,
  type BotDelegation,
  type BotHarnessOption,
  type BotLogin,
  type BotToolRole,
  type ProviderKind,
} from '@droidex/protocol';

type ChildRole = Exclude<BotToolRole, 'home'>;

// What each harness gives each role, and which accounts the user turned off in
// Delegation.

const GATED_WRITER =
  'Its own worktree, or the folder itself outside Git, every step decided by DROIDEX before it runs, no sandbox';
const GATED_HOME = 'Its own folder, every step decided by DROIDEX before it runs, no sandbox';

/** How far Bot itself goes without the user, as far as a writer does unless told otherwise. */
export const HOME_AUTONOMY: Autonomy = 'medium';

/**
 * What a role can do on each harness (docs/internal/bot-architecture.md 4.3).
 * Every harness runs every kind of child. Codex keeps Bot itself and a writer in
 * a sandbox; the others ask DROIDEX before each step (childSteps.ts). Bot itself
 * runs only where its scope is named.
 */
const SCOPES: Readonly<
  Record<ProviderKind, Readonly<Record<ChildRole, string> & { home?: string }>>
> = {
  claude: {
    home: GATED_HOME,
    reader: 'Read/Glob/Grep and web, strict MCP (droidex-bot reader)',
    writer: GATED_WRITER,
  },
  codex: {
    home: 'Workspace-write sandbox in its own folder, every step out of it decided by DROIDEX',
    reader:
      'Read-only sandbox and web search, approvals never, outside MCP servers off (droidex-bot reader)',
    writer: 'Workspace-write sandbox in its own folder, every step out of it decided by DROIDEX',
  },
  droid: {
    home: GATED_HOME,
    reader: 'Read/Grep/Glob/LS and web, autonomy off, Bot-only Factory home (droidex-bot reader)',
    writer: GATED_WRITER,
  },
  opencode: {
    reader: 'Read/glob/grep/list and web, all else denied (droidex-bot reader)',
    writer: GATED_WRITER,
  },
  devin: {
    reader: 'Ask mode, every command refused (droidex-bot reader)',
    writer: GATED_WRITER,
  },
};

export const NO_HOME_HERE = 'Bot itself cannot run on this agent yet. Its children can.';

/** Whether Bot itself, not only its children, may run on the harness. */
export function runsHome(provider: ProviderKind): boolean {
  return SCOPES[provider].home !== undefined;
}

/**
 * Whether the role gets the browser and computer use on the harness. Devin's read-only
 * mode calls only tools that say they are read-only, and these act.
 */
export function usesAgentTools(provider: ProviderKind, role: BotToolRole): boolean {
  return provider !== 'devin' || role === 'writer';
}

/** Whether the harness starts a writer's commands in a sandbox, and asks before one leaves it. */
export function hasSandbox(provider: ProviderKind): boolean {
  return provider === 'codex';
}

export function childRole(kind: BotChildKind): ChildRole {
  return kind === 'implement' ? 'writer' : 'reader';
}

/** Why a child of this kind cannot run at `autonomy` on the harness, or undefined. */
export function autonomyRefusal(
  kind: BotChildKind,
  provider: ProviderKind,
  autonomy: Autonomy,
): string | undefined {
  if (kind !== 'implement')
    return autonomy === 'off' ? undefined : 'This child only reads, so leave its autonomy out.';
  // None of Devin's modes that can edit asks before an edit.
  if (provider === 'devin' && autonomy === 'off')
    return 'Devin edits files without asking first, so low is the least it can run at.';
}

export function harnessRoles(provider: ProviderKind): BotHarnessOption['roles'] {
  return BOT_TOOL_ROLES.map((role) => {
    const scope = SCOPES[provider][role];
    return scope === undefined
      ? { role, available: false, scope: 'Unavailable', reason: NO_HOME_HERE }
      : {
          role,
          available: true,
          scope: `${scope}, ${usesAgentTools(provider, role) ? '' : 'no '}browser and computer use`,
        };
  });
}

export function sameLogin(left: BotLogin, right: BotLogin): boolean {
  return left.provider === right.provider && left.droidProfile === right.droidProfile;
}

/** An account is on for Home and children until the user turns it off. */
export function isLoginEnabled(
  login: BotLogin,
  { logins }: Pick<BotDelegation, 'logins'>,
): boolean {
  return logins.find((item) => sameLogin(item.login, login))?.enabled ?? true;
}
