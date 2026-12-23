import {
  BOT_TOOL_ROLES,
  type BotChildKind,
  type BotDelegation,
  type BotHarnessOption,
  type BotLogin,
  type BotToolRole,
  type ProviderKind,
} from '@droidex/protocol';

// Which role may run on which harness account: what the harness contains, and
// what the user turned off in Delegation.

type ChildRole = Exclude<BotToolRole, 'home'>;

type RoleCapability =
  | { readonly proven: true; readonly scope: string }
  | { readonly proven: false; readonly scope: string; readonly reason: string };

function unprovenAdapter(name: string): Readonly<Record<BotToolRole, RoleCapability>> {
  return {
    home: {
      proven: false,
      scope: 'Unavailable',
      reason: `${name} Home containment is not proven yet.`,
    },
    reader: {
      proven: false,
      scope: 'Unavailable',
      reason: `${name} reader containment is not proven yet.`,
    },
    writer: {
      proven: false,
      scope: 'Unavailable',
      reason: `${name} writer containment is not proven yet.`,
    },
  };
}

/**
 * Per-harness, per-role containment matrix (docs/internal/bot-architecture.md 4.3).
 * Codex contains every role. Claude Code and Droid contain Home and readers but
 * have no sandbox for a writer (providers/droid/droidBotContainment.ts).
 * OpenCode and Devin stay gated until their adapter containment checks pass.
 */
const CAPABILITIES: Readonly<Record<ProviderKind, Readonly<Record<BotToolRole, RoleCapability>>>> =
  {
    claude: {
      home: { proven: true, scope: 'Read/Glob/Grep, strict MCP (droidex-bot home)' },
      reader: { proven: true, scope: 'Read/Glob/Grep, strict MCP (droidex-bot reader)' },
      writer: {
        proven: false,
        scope: 'Unavailable',
        reason: 'Claude Code has no sandbox that keeps a writer inside its worktree.',
      },
    },
    codex: {
      home: {
        proven: true,
        scope: 'Read-only sandbox, approvals never, outside MCP servers off (droidex-bot home)',
      },
      reader: {
        proven: true,
        scope: 'Read-only sandbox, approvals never, outside MCP servers off (droidex-bot reader)',
      },
      writer: {
        proven: true,
        scope: 'Workspace-write sandbox in worktree, no network, on-request approvals',
      },
    },
    droid: {
      home: {
        proven: true,
        scope: 'Read/Grep/Glob/LS, autonomy off, Bot-only Factory home (droidex-bot home)',
      },
      reader: {
        proven: true,
        scope: 'Read/Grep/Glob/LS, autonomy off, Bot-only Factory home (droidex-bot reader)',
      },
      writer: {
        proven: false,
        scope: 'Unavailable',
        reason: 'Droid has no sandbox that keeps a writer inside its worktree.',
      },
    },
    opencode: unprovenAdapter('OpenCode'),
    devin: unprovenAdapter('Devin'),
  };

export function childRole(kind: BotChildKind): ChildRole {
  return kind === 'implement' ? 'writer' : 'reader';
}

export function roleCapability(provider: ProviderKind, role: BotToolRole): RoleCapability {
  return CAPABILITIES[provider][role];
}

export function harnessRoles(provider: ProviderKind): BotHarnessOption['roles'] {
  return BOT_TOOL_ROLES.map((role) => ({ role, ...CAPABILITIES[provider][role] }));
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

export function mayLaunch(
  delegation: Pick<BotDelegation, 'logins'>,
  role: ChildRole,
  login: BotLogin,
): boolean {
  return roleCapability(login.provider, role).proven && isLoginEnabled(login, delegation);
}
