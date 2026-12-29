import { isAutonomyHigher } from '../providers/sessionAutonomy.js';
import { botToolSet } from './botMcpServer.js';
import { autonomyRefusal, childRole, isLoginEnabled } from './botRoles.js';
import {
  isOpenCommitment,
  ownerOf,
  takesChildren,
  type BotChildLaunch,
  type BotRecord,
} from './botStore.js';
import { helpersOf } from './commitments.js';

/** Whether a child was opened with the tools it would get now. A chat keeps the ones it started with. */
export function hasCurrentTools({ kind, manifest }: BotChildLaunch): boolean {
  return manifest === botToolSet(childRole(kind));
}

/**
 * How far a child goes by itself from its next step on, before its chat has taken a new level.
 * A helper goes no further than the agent it helps does now.
 */
export function autonomyNow(bot: Readonly<BotRecord>, child: BotChildLaunch) {
  const { autonomy } = child.pending ?? child;
  const owner = ownerOf(bot, child.appSessionId);
  const limit = owner && (owner.pending ?? owner).autonomy;
  return limit && isAutonomyHigher(autonomy, limit) ? limit : autonomy;
}

/** Has the helpers of `owner` run no higher than it does, each from its next message on. */
export function lowerHelpers(draft: BotRecord, owner: BotChildLaunch): void {
  const { autonomy: limit } = owner.pending ?? owner;
  for (const { child: helper } of helpersOf(draft, owner.appSessionId)) {
    const { settings, autonomy } = helper.pending ?? helper;
    // Some harnesses cannot run a writer at off. What it asks is judged by its owner's level anyway.
    const isRefused = autonomyRefusal(helper.kind, settings.login.provider, limit) !== undefined;
    const lowest = isRefused ? 'low' : limit;
    if (!isAutonomyHigher(autonomy, lowest)) continue;
    helper.pending = { settings, autonomy: lowest };
    helper.settingsRevision += 1;
  }
}

/**
 * Whether the user's delegation still covers this child: its open commitment, workspace, login and
 * tools, and those of the agent it helps.
 */
export function childInScope(bot: Readonly<BotRecord>, child: BotChildLaunch): boolean {
  const owner = ownerOf(bot, child.appSessionId);
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  return (
    commitment !== undefined &&
    isOpenCommitment(commitment) &&
    bot.delegation.workspaces.includes(child.workspaceGrant) &&
    isLoginEnabled(child.settings.login, bot.delegation) &&
    hasCurrentTools(child) &&
    (owner === undefined || childInScope(bot, owner))
  );
}

export function requireChildScope(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  if (!childInScope(bot, child))
    throw new Error('This child no longer has an active assignment and workspace grant.');
}

/** Whether a child may take or go on with a turn: neither Bot nor its commitment is paused or over. */
export function mayWork(bot: Readonly<BotRecord>, child: BotChildLaunch): boolean {
  const commitment = bot.commitments.find((item) => item.commitmentId === child.commitmentId);
  return !bot.paused && takesChildren(commitment?.status);
}

export function requireChildDispatch(bot: Readonly<BotRecord>, child: BotChildLaunch): void {
  if (!mayWork(bot, child)) throw new Error('Resume the commitment before dispatching this child.');
}
