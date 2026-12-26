import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import type { Autonomy } from '@droidex/protocol';
import {
  approvalMerges,
  classifyApproval,
  gatePrompts,
  watchesCi,
  worktreeGateContext,
  type ApprovalGate,
  type GateApproval,
} from '../projects/gateApproval.js';
import type { GateContext, PullRequestMerge } from '../projects/gateNet.js';
import { mergesElsewhere } from '../projects/mergeBases.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { GhRunner } from '../pullRequests/prSnapshot.js';
import { canonicalPath } from '../filesystemPaths.js';
import { isPathInside } from '../usage/isPathInside.js';
import { isScratchFolder } from './childFolder.js';

/**
 * What is a Bot chat's own: the folder it works in and, for a writer in a
 * worktree, its branch and the pull request DROIDEX watches.
 */
interface Own {
  cwd: string;
  branch?: string;
  pr?: string;
  /** The user said yes to this very step, so what it deletes in the folder is theirs to lose. */
  isAgreed?: true;
}

/** A worktree is in a folder made for it alone, any other folder has neighbours, and the tools use the temporary ones. */
const ownFolders = ({ cwd, branch }: Own) => [branch ? dirname(cwd) : cwd, tmpdir(), '/tmp'];

/** What is its own, a Bot chat may rewrite and answer on. */
function gateContext(own: Own): GateContext {
  return {
    ...worktreeGateContext(own.cwd),
    ownBranch: own.branch,
    ownPr: own.pr,
    ownFolders: ownFolders(own),
    inPlace: !own.branch && !own.isAgreed && !isScratchFolder(own.cwd),
  };
}

/** The gate a Bot chat's step meets. */
export function botGate(approval: ProviderApprovalRequest, own: Own): ApprovalGate {
  return classifyApproval(approval, gateContext(own));
}

/**
 * The pull requests a Bot chat's step merges, when no gate holds what else it
 * does. Such a step needs no user once `mergesElsewhere` holds for them.
 */
export function botMerges(approval: GateApproval, own: Own): PullRequestMerge[] | undefined {
  return approvalMerges(approval, gateContext(own));
}

/**
 * What a writer's or Home's native step merges, when it runs without waiting for
 * the user but for that. Its autonomy decides (Section 4.3): edits in its own
 * folder from `low`, any command at `medium`, Git and what leaves a sandbox
 * included, and all of it at `high`. A gated or unreadable step always waits. A
 * command is read, never confined, so this keeps an honest agent on its task and
 * is no boundary.
 */
export function allowedMerges(
  approval: ProviderApprovalRequest,
  own: Own,
  autonomy: Autonomy,
): PullRequestMerge[] | undefined {
  if (autonomy === 'off' || watchesCi(approval)) return;
  const merges = botMerges(approval, own);
  if (!merges || autonomy === 'high' || autonomy === 'bypass') return merges;
  const folders = ownFolders(own).map(canonicalPath);
  const isAllowed = gatePrompts(approval).every(({ toolKind, filePaths = [], cwd }) => {
    if (toolKind !== 'edit' && toolKind !== 'delete') return autonomy === 'medium';
    const isOwn = (path: string) => {
      // A link in its folder can lead out of it.
      const file = canonicalPath(resolve(cwd ?? own.cwd, path));
      return folders.some((folder) => isPathInside(folder, file));
    };
    return filePaths.length > 0 && filePaths.every(isOwn);
  });
  return isAllowed ? merges : undefined;
}

/**
 * Whether a step runs without the user, once GitHub said where what it merges
 * goes. `merges` is read again after that, since a chat can lose its say meanwhile.
 */
export async function mayRun(
  gh: GhRunner,
  merges: () => PullRequestMerge[] | undefined,
): Promise<boolean> {
  const merged = merges();
  if (!merged?.length) return merged !== undefined;
  return (await mergesElsewhere(gh, merged)) && merges() !== undefined;
}
