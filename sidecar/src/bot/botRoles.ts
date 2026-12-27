import {
  HARNESSES,
  harnessDefinition,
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

/** How far Bot itself goes without the user, as far as a writer does unless told otherwise. */
export const HOME_AUTONOMY: Autonomy = 'high';

/**
 * What a role can do on each harness (docs/internal/bot-architecture.md 4.3).
 * Every harness Bot uses runs every kind of child. A sandboxed one keeps Bot
 * itself and a writer in its sandbox; the others ask DROIDEX before each step
 * (childSteps.ts). Bot itself runs only where its scope is named.
 */
function roleScope(provider: ProviderKind, role: BotToolRole): string | undefined {
  const bot = harnessDefinition(provider).bot;
  if (role === 'home') return bot?.home?.scope;
  return role === 'reader' ? bot?.readerScope : bot?.writerScope;
}

export const NO_HOME_HERE = 'Bot itself cannot run on this agent yet. Its children can.';

/** Whether Bot itself, not only its children, may run on the harness. */
export function runsHome(provider: ProviderKind): boolean {
  return roleScope(provider, 'home') !== undefined;
}

/** Whether the role gets the browser and computer use on the harness. */
export function usesAgentTools(provider: ProviderKind, role: BotToolRole): boolean {
  const bot = harnessDefinition(provider).bot;
  return bot !== null && (role === 'writer' || bot.readerUsesAgentTools);
}

/** Whether the harness starts a writer's commands in a sandbox, and asks before one leaves it. */
export function hasSandbox(provider: ProviderKind): boolean {
  return harnessDefinition(provider).bot?.sandbox ?? false;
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
  const { name, autonomy: modes } = HARNESSES[provider];
  if (!modes.asksBeforeEdits && autonomy === 'off')
    return `${name} edits files without asking first, so low is the least it can run at.`;
}

export function harnessRoles(provider: ProviderKind): BotHarnessOption['roles'] {
  return BOT_TOOL_ROLES.map((role) => {
    const scope = roleScope(provider, role);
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
