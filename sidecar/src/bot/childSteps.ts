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
import type { BotChildLaunch } from './botStore.js';

/** What is a writer child's own: its worktree, its branch, and its pull request once DROIDEX watches it. */
interface Own extends Pick<BotChildLaunch['workspace'], 'cwd' | 'branch'> {
  pr?: string;
}

/** Its worktree is in a folder made for it alone, and its tools use the temporary ones. */
const ownFolders = ({ cwd }: Own) => [dirname(cwd), tmpdir(), '/tmp'];

/** The gate a writer child's step meets. What is its own, it may rewrite and answer on. */
export function childGate(approval: ProviderApprovalRequest, own: Own): ApprovalGate {
  return classifyApproval(approval, {
    ...worktreeGateContext(own.cwd),
    ownBranch: own.branch,
    ownPr: own.pr,
    ownFolders: ownFolders(own),
  });
}

/**
 * Whether a writer child's native step runs without waiting, by the autonomy
 * Bot gave it (Section 4.3): edits in its worktree from `low`, any command at
 * `medium`, Git and what leaves a sandbox included, and all of it at `high`. A
 * gated or unreadable step never does. A command is read, never confined, so
 * this keeps an honest agent on its task and is no boundary.
 */
export function allowBotChildStep(
  approval: ProviderApprovalRequest,
  own: Own,
  autonomy: Autonomy,
): boolean {
  if (autonomy === 'off' || watchesCi(approval)) return false;
  if (childGate(approval, own) !== 'none') return false;
  if (autonomy === 'high') return true;
  const folders = ownFolders(own).map(canonicalPath);
  return gatePrompts(approval).every(({ toolKind, filePaths = [], cwd }) => {
    if (toolKind !== 'edit' && toolKind !== 'delete') return autonomy === 'medium';
    const isOwn = (path: string) => {
      // A link in the worktree can lead out of it.
      const file = canonicalPath(resolve(cwd ?? own.cwd, path));
      return folders.some((folder) => isPathInside(folder, file));
    };
    return filePaths.length > 0 && filePaths.every(isOwn);
  });
}
