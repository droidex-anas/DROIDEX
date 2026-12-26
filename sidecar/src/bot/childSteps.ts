import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import type { Autonomy } from '@droidex/protocol';
import {
  classifyApproval,
  gatePrompts,
  watchesCi,
  worktreeGateContext,
  type ApprovalGate,
} from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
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

/** The gate a Bot chat's step meets. What is its own, it may rewrite and answer on. */
export function botGate(approval: ProviderApprovalRequest, own: Own): ApprovalGate {
  return classifyApproval(approval, {
    ...worktreeGateContext(own.cwd),
    ownBranch: own.branch,
    ownPr: own.pr,
    ownFolders: ownFolders(own),
    inPlace: !own.branch && !own.isAgreed && !isScratchFolder(own.cwd),
  });
}

/**
 * Whether a writer's or Home's native step runs without waiting, by its
 * autonomy (Section 4.3): edits in its own folder from `low`, any command at
 * `medium`, Git and what leaves a sandbox included, and all of it at `high`. A
 * gated or unreadable step never does. A command is read, never confined, so
 * this keeps an honest agent on its task and is no boundary.
 */
export function allowBotStep(
  approval: ProviderApprovalRequest,
  own: Own,
  autonomy: Autonomy,
): boolean {
  if (autonomy === 'off' || watchesCi(approval)) return false;
  if (botGate(approval, own) !== 'none') return false;
  if (autonomy === 'high' || autonomy === 'bypass') return true;
  const folders = ownFolders(own).map(canonicalPath);
  return gatePrompts(approval).every(({ toolKind, filePaths = [], cwd }) => {
    if (toolKind !== 'edit' && toolKind !== 'delete') return autonomy === 'medium';
    const isOwn = (path: string) => {
      // A link in its folder can lead out of it.
      const file = canonicalPath(resolve(cwd ?? own.cwd, path));
      return folders.some((folder) => isPathInside(folder, file));
    };
    return filePaths.length > 0 && filePaths.every(isOwn);
  });
}
