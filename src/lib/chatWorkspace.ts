import { createGitWorktree, getGitEnvironment, getGitWorktrees } from './git';
import type { GitActionResult, GitEnvironment, GitWorktree } from '../types/vcs';

export type ChatExecutionMode = 'worktree' | 'persistent-worktree' | 'local';

export type ChatWorkingDirectoryResult =
  | { ok: true; path: string }
  | { ok: false; reason: string; message?: string };

const WORKTREE_NAME_STOP_WORDS = new Set(
  [
    // Connectors, auxiliaries, questions, and pronouns.
    'a an the and or but if then else when while for to from of in on onto at by with without within into over under after before between through during per via as about around across toward towards',
    'is are was were be been being am do does did doing done can could should would will shall may might must not no nor',
    'don dont doesnt doesn didnt didn isn aren ain cant couldnt couldn shouldnt shouldn wouldnt wouldn wont haven',
    'why what how who whom whose which where',
    'i im id ill ive me my mine we our ours you your yours u he she they them their it its this that these those there here t ll re ve s d m',
    // Conversational framing and product-container words.
    'please pls hey hi okay ok so well now just really actually basically literally simply currently recent recently any also too very',
    'some something anything everything nothing one ones thing things',
    'want wants wanted need needs needed like make makes made making get gets got getting let lets have has had having use using used work works working change changes changed',
    'continue continued continuing think thinking thought wondering again new another same better bad good af more most much many allow allows allowed able',
    'chat chats session sessions',
  ].flatMap((words) => words.split(' ')),
);
const MAX_WORKTREE_INTENT_WORDS = 4;
const MAX_WORKTREE_INTENT_LENGTH = 30;

function worktreeIntentWords(title: string): string[] {
  const words =
    title
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, '')
      .match(/[a-z0-9]+/g) ?? [];
  const meaningful = words.filter((word) => !WORKTREE_NAME_STOP_WORDS.has(word));
  return meaningful;
}

// The first prompt is evidence for the name, not the name itself: keep a few
// content words and drop conversational framing so paths stay scannable.
export function chatWorktreeName(title: string, clientRef: string): string {
  const suffix =
    clientRef
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(-5) || 'chat';
  const chosen: string[] = [];
  for (const word of worktreeIntentWords(title)) {
    if (chosen.length >= MAX_WORKTREE_INTENT_WORDS) break;
    const length = chosen.join('-').length + word.length + (chosen.length > 0 ? 1 : 0);
    if (length > MAX_WORKTREE_INTENT_LENGTH && chosen.length > 0) break;
    chosen.push(word.slice(0, MAX_WORKTREE_INTENT_LENGTH));
  }
  const intent = chosen.join('-') || 'chat';
  return `${intent}-${suffix}`;
}

export function isChatWorktreePath(cwd: string): boolean {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  const marker = parts.lastIndexOf('.worktrees');
  return marker >= 0 && parts.length === marker + 3;
}

export function resolveMainCheckout(
  environment: GitEnvironment,
  worktrees: readonly Pick<GitWorktree, 'path' | 'branch' | 'isMain'>[],
): { path: string; branch?: string } | null {
  const main = worktrees.find((worktree) => worktree.isMain && worktree.path);
  if (main?.path) return { path: main.path, ...(main.branch ? { branch: main.branch } : {}) };
  if (environment.isLinkedWorktree || !environment.repoRoot) return null;
  return {
    path: environment.repoRoot,
    ...(environment.branch ? { branch: environment.branch } : {}),
  };
}

export async function prepareChatWorkingDirectory(
  cwd: string,
  options: {
    executionMode: ChatExecutionMode;
    base?: string;
    name: string;
  },
): Promise<ChatWorkingDirectoryResult> {
  if (!cwd || options.executionMode === 'local') return { ok: true, path: cwd };

  const [env, worktrees] = await Promise.all([getGitEnvironment(cwd), getGitWorktrees(cwd)]);
  if (!env.isRepo) return { ok: true, path: cwd };

  const mainCheckout = resolveMainCheckout(env, worktrees);
  if (!mainCheckout) {
    return {
      ok: false,
      reason: 'worktree_discovery_pending',
      message: 'The repository worktrees are still loading. Try again.',
    };
  }

  const base = options.base ?? env.defaultRef ?? env.branch ?? env.head ?? 'HEAD';
  const result: GitActionResult =
    options.executionMode === 'persistent-worktree'
      ? await createGitWorktree(mainCheckout.path, {
          branch: options.name,
          base,
          newBranch: true,
        })
      : await createGitWorktree(mainCheckout.path, {
          detached: true,
          base,
          name: options.name,
        });
  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason ?? 'worktree_create_failed',
      ...(result.message ? { message: result.message } : {}),
    };
  }
  if (!result.path) {
    return {
      ok: false,
      reason: 'worktree_create_failed',
      message: 'Git did not return the new worktree path.',
    };
  }
  return { ok: true, path: result.path };
}
