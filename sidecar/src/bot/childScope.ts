import { isDeepStrictEqual } from 'node:util';
import type { BotChildKind, BotHomeSettings, BotToolRole, ProviderKind } from '@droidex/protocol';
import { botToolSet } from './botMcpServer.js';
import type { BotChildLaunch, BotRecord } from './botStore.js';

export function childRole(kind: BotChildKind): Exclude<BotToolRole, 'home'> {
  return kind === 'implement' ? 'writer' : 'reader';
}

/** Only the Codex adapter currently contains writer tools; Claude Code and Droid contain readers. */
export function runsChildRole(provider: ProviderKind, role: Exclude<BotToolRole, 'home'>): boolean {
  return provider === 'codex' || (role === 'reader' && ['claude', 'droid'].includes(provider));
}

/** Whether the launcher can start this role on this account. It opens each harness's default account only. */
export function launchesChild(
  { provider, droidProfile }: BotHomeSettings['login'],
  role: Exclude<BotToolRole, 'home'>,
): boolean {
  return droidProfile === undefined && runsChildRole(provider, role);
}

/** Whether the launcher can start this role on this account and the delegation lets it. */
export function mayLaunch(
  { logins }: Pick<BotRecord['delegation'], 'logins'>,
  role: Exclude<BotToolRole, 'home'>,
  login: BotHomeSettings['login'],
): boolean {
  if (!launchesChild(login, role)) return false;
  return logins.some((grant) => grant.enabled && isDeepStrictEqual(grant.login, login));
}

/** Whether the user's delegation still covers this child: its open commitment, workspace, login and tools. */
export function childInScope(bot: Readonly<BotRecord>, child: BotChildLaunch): boolean {
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  return (
    commitment !== undefined &&
    !['verified', 'failed', 'cancelled'].includes(commitment.status) &&
    bot.delegation.workspaces.includes(child.workspaceGrant) &&
    mayLaunch(bot.delegation, childRole(child.kind), child.settings.login) &&
    child.manifest === botToolSet(childRole(child.kind))
  );
}

export function requireChildScope(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  if (!childInScope(bot, child))
    throw new Error('This child no longer has an active assignment and workspace grant.');
}

export function requireChildDispatch(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  if (
    bot.paused ||
    !['ready', 'running', 'needs-user'].some((status) => status === commitment?.status)
  )
    throw new Error('Resume the commitment before dispatching this child.');
}
