import { AnimatePresence, motion } from 'framer-motion';
import { GitBranch, Laptop, RefreshCw, Worktree } from '@droidex/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { shallowEqual, useStoreApi, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { reanchorSessionsForWorktreeRemoval } from '../lib/worktreeCommands';
import {
  getGitBranches,
  getGitDiffStat,
  getGitWorktrees,
  isWorktreeInUse,
  removeGitWorktree,
} from '../lib/git';
import { detectPullRequest } from '../lib/github';
import { activeSessionCwds } from '../lib/sessions';
import { readProjects } from '../features/projects/client';
import { projectChatIds } from '../features/projects/projectActivity';
import { selectedChats } from '../features/tabs/tabStrip';
import { toast } from '../lib/toast';
import { utilityTerminalCwds } from '../lib/utilityPanel';
import { cleanupActiveCwds } from '../lib/worktreeCleanupOwnership';
import { linkedSessionsForWorktree, uniqueWorktreeRepositories } from '../lib/worktreeSettings';
import { removeWorktreeAndReanchor } from '../lib/worktreeRemoval';
import type { ChatExecutionMode } from '../lib/chatWorkspace';
import {
  defaultChatExecutionMode,
  setDefaultChatExecutionMode,
} from '../lib/worktreeStartPreference';
import {
  automaticWorktreeCleanupEnabled,
  setAutomaticWorktreeCleanupEnabled,
} from '../lib/worktreeCleanupPreference';
import { workspaceName } from '../lib/workspaces';
import type { GitActionResult, GitBranchList, GitWorktree, PullRequest } from '../types/vcs';
import { WorktreeCleanupControls } from './WorktreeCleanupControls';
import { WorktreeRemovalDialog } from './WorktreeRemovalDialog';
import { WorktreeSettingsRow } from './WorktreeSettingsRow';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { EmptyState } from './ui/EmptyState';
import { PageHeader } from './ui/Page';
import { Card } from './ui/Card';
import { Select } from './ui/Select';

const VISIBLE_WORKTREE_LIMIT = 5;
const PULL_REQUEST_LOOKUP_CONCURRENCY = 6;

interface WorktreeDetails {
  worktree: GitWorktree;
  pullRequest: PullRequest | null;
}

interface RepositoryWorktrees {
  root: string;
  branches: GitBranchList;
  worktrees: WorktreeDetails[];
}

interface RemovalConfirmation {
  repository: RepositoryWorktrees;
  details: WorktreeDetails;
  changedFileCount: number | null;
  linkedSessionCount: number;
  isMerged: boolean;
}

function branchWasDeleted(result: GitActionResult): boolean {
  return 'branchDeleted' in result && result.branchDeleted === true;
}

function notifyWorktreeRemoved(
  result: GitActionResult,
  reanchored: number,
  reanchorFailed: boolean,
  branch: string | null,
): void {
  if (reanchorFailed) {
    toast.error('Worktree removed, but linked chats could not be moved to main');
  } else {
    const outcomes = ['Worktree removed'];
    if (reanchored > 0) {
      const chats = reanchored === 1 ? 'chat' : 'chats';
      outcomes.push(`${String(reanchored)} ${chats} moved to main`);
    }
    if (branchWasDeleted(result)) outcomes.push('merged branch deleted');
    toast.success(outcomes.join('; '));
  }
  if (branch && !branchWasDeleted(result)) {
    toast.info('Local branch kept because Git did not confirm it was safe to delete');
  }
}

async function enrichPullRequests(
  repositories: RepositoryWorktrees[],
): Promise<RepositoryWorktrees[]> {
  const candidates: { path: string; branch: string }[] = [];
  for (const repository of repositories) {
    for (const { worktree } of repository.worktrees) {
      if (!worktree.isMain && worktree.path && worktree.branch) {
        candidates.push({ path: worktree.path, branch: worktree.branch });
      }
    }
  }

  const pullRequestsByPath = new Map<string, PullRequest | null>();
  const enrichCandidate = async (index: number): Promise<void> => {
    if (index >= candidates.length) return;
    const candidate = candidates[index];
    const detected = await detectPullRequest(candidate.path, candidate.branch);
    pullRequestsByPath.set(candidate.path, detected.ok ? detected.pr : null);
    await enrichCandidate(index + PULL_REQUEST_LOOKUP_CONCURRENCY);
  };
  await Promise.all(
    candidates.slice(0, PULL_REQUEST_LOOKUP_CONCURRENCY).map((_, index) => enrichCandidate(index)),
  );

  return repositories.map((repository) => ({
    ...repository,
    worktrees: repository.worktrees.map((details) => ({
      ...details,
      pullRequest: details.worktree.path
        ? (pullRequestsByPath.get(details.worktree.path) ?? null)
        : null,
    })),
  }));
}

export function WorktreesSettings() {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const state = useStoreSelector(
    (current) => ({
      sessions: current.sessions,
      workspaceCwds: current.workspaceCwds,
      activeAppSessionId: current.activeAppSessionId,
      tabStrip: current.tabStrip,
      draftChat: current.draftChat,
      childSessions: current.childSessions,
      childRuntime: current.childRuntime,
      utilityPanels: current.utilityPanels,
    }),
    shallowEqual,
  );
  const [repositories, setRepositories] = useState<RepositoryWorktrees[]>([]);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<RemovalConfirmation | null>(null);
  const [expandedWorktrees, setExpandedWorktrees] = useState<Set<string>>(() => new Set());
  const [expandedRepositories, setExpandedRepositories] = useState<Set<string>>(() => new Set());
  const [defaultMode, setDefaultMode] = useState<ChatExecutionMode>(() =>
    defaultChatExecutionMode(),
  );
  const [automaticCleanup, setAutomaticCleanup] = useState(() => automaticWorktreeCleanupEnabled());
  const loadRequest = useRef(0);
  const removalCheckRequest = useRef(0);
  const removingRef = useRef(false);
  const sessions = useMemo(() => Object.values(state.sessions), [state.sessions]);

  const load = useCallback(async () => {
    const requestId = ++loadRequest.current;
    setLoading(true);
    const candidates = await Promise.all(
      state.workspaceCwds.map(async (cwd) => ({
        cwd,
        worktrees: await getGitWorktrees(cwd, { live: true }),
      })),
    );
    const loadedRepositories = await Promise.all(
      uniqueWorktreeRepositories(candidates).map(
        async (candidate): Promise<RepositoryWorktrees | null> => {
          const { root } = candidate;
          const worktrees = candidate.worktrees.filter(
            (worktree) => !worktree.bare && worktree.path,
          );
          if (!worktrees.some((worktree) => !worktree.isMain)) return null;
          const branches = await getGitBranches(root);
          return {
            root,
            branches,
            worktrees: worktrees.map((worktree) => ({ worktree, pullRequest: null })),
          };
        },
      ),
    );
    const next = loadedRepositories.filter(
      (repository): repository is RepositoryWorktrees => repository !== null,
    );
    if (requestId !== loadRequest.current) return;
    setRepositories(next);
    setLoading(false);

    void enrichPullRequests(next)
      .then((enriched) => {
        if (requestId === loadRequest.current) setRepositories(enriched);
      })
      .catch((error: unknown) => {
        console.warn('Could not load worktree pull request metadata', error);
      });
  }, [state.workspaceCwds]);

  useEffect(() => {
    void load();
  }, [load]);

  const sessionCwds = activeSessionCwds({
    sessions,
    selectedAppSessionIds: selectedChats(state),
    draftCwd: state.draftChat?.cwd,
    childSessions: state.childSessions,
    childRuntime: state.childRuntime,
    pinnedCwds: utilityTerminalCwds(
      state.utilityPanels,
      Object.fromEntries(sessions.map((session) => [session.appSessionId, session.cwd])),
    ),
  });
  const cleanupRepositories = useMemo(
    () =>
      repositories.map((repository) => ({
        root: repository.root,
        worktrees: repository.worktrees.map((details) => details.worktree),
      })),
    [repositories],
  );

  const getCleanupSessionCwds = useCallback(
    () => cleanupActiveCwds(store.getState(), cleanupRepositories),
    [cleanupRepositories, store],
  );

  const beginRemoval = async (
    repository: RepositoryWorktrees,
    details: WorktreeDetails,
    linkedSessionCount: number,
    isMerged: boolean,
  ) => {
    const path = details.worktree.path;
    if (!path || checking || removing) return;
    const requestId = ++removalCheckRequest.current;
    setChecking(path);
    setConfirmation({
      repository,
      details,
      changedFileCount: null,
      linkedSessionCount,
      isMerged,
    });
    try {
      const status = await getGitDiffStat(path, 'uncommitted');
      if (requestId !== removalCheckRequest.current) return;
      if (!status) {
        setConfirmation(null);
        toast.error('Could not check this worktree for unsaved changes');
        return;
      }
      setConfirmation((current) =>
        current?.details.worktree.path === path
          ? { ...current, changedFileCount: status.files }
          : current,
      );
    } finally {
      if (requestId === removalCheckRequest.current) setChecking(null);
    }
  };

  const remove = async (
    repository: RepositoryWorktrees,
    details: WorktreeDetails,
    discardChanges: boolean,
  ): Promise<boolean> => {
    const path = details.worktree.path;
    if (!path || removingRef.current) return false;
    removingRef.current = true;
    setRemoving(path);
    try {
      const options = { path, deleteBranch: true, force: discardChanges };
      const { result, reanchored, reanchorFailed } = await removeWorktreeAndReanchor(
        () => removeGitWorktree(repository.root, options),
        () => reanchorSessionsForWorktreeRemoval(path, repository.root),
      );
      if (!result.ok) {
        if (
          result.reason === 'not_clean' ||
          /not.*clean|dirty|contains modified/i.test(result.message ?? '')
        ) {
          toast.error('Has uncommitted changes — commit or discard them first');
        } else {
          toast.error(result.message ?? 'Could not remove worktree');
        }
        return false;
      }
      notifyWorktreeRemoved(result, reanchored, reanchorFailed, details.worktree.branch);
      await load();
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not prepare worktree removal');
      return false;
    } finally {
      removingRef.current = false;
      setRemoving(null);
    }
  };

  const linkedCount = repositories.reduce(
    (count, repository) =>
      count + repository.worktrees.filter(({ worktree }) => !worktree.isMain).length,
    0,
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
    >
      <PageHeader
        title="Worktrees"
        description="Manage worktrees and open their linked conversations."
        actions={
          <>
            <WorktreeCleanupControls
              repositories={cleanupRepositories}
              getSessionCwds={getCleanupSessionCwds}
              disabled={loading || linkedCount === 0}
              onComplete={load}
            />
            <Button
              variant="ghost"
              icon={RefreshCw}
              loading={loading}
              onClick={() => void load()}
              title="Refresh worktrees"
              aria-label="Refresh worktrees"
            />
          </>
        }
      />

      <Card className="mb-6">
        <SettingRow
          label="Default for new chats"
          description="Where new conversations start in a Git repository. You can still change it before sending."
        >
          <Select<ChatExecutionMode>
            label="Default for new chats"
            value={defaultMode}
            options={[
              {
                value: 'local',
                label: 'Work locally',
                icon: <Laptop aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />,
              },
              {
                value: 'worktree',
                label: 'Temporary worktree',
                icon: <Worktree aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />,
              },
              {
                value: 'persistent-worktree',
                label: 'Persistent worktree',
                icon: <GitBranch aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />,
              },
            ]}
            onChange={(mode) => {
              if (setDefaultChatExecutionMode(mode)) setDefaultMode(mode);
              else toast.error('Could not save default chat location');
            }}
          />
        </SettingRow>
        <SettingRow
          switchControl
          label="Automatic cleanup"
          description="Finished temporary worktrees are removed only when no source changes or unique commits remain. Generated dependency and build output is disposable; anything uncertain stays listed here."
        >
          <Switch
            label="Automatic temporary worktree cleanup"
            checked={automaticCleanup}
            onChange={(enabled) => {
              setAutomaticWorktreeCleanupEnabled(enabled);
              setAutomaticCleanup(enabled);
            }}
          />
        </SettingRow>
      </Card>

      {linkedCount === 0 ? (
        <motion.div
          key={loading ? 'loading' : 'empty'}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
        >
          {loading ? (
            <p className="py-10 text-center text-body text-muted">Scanning workspaces…</p>
          ) : (
            <EmptyState
              icon={Worktree}
              title="No linked worktrees yet"
              description="Worktrees your chats work in show up here, grouped by repository."
            />
          )}
        </motion.div>
      ) : (
        repositories.map((repository, repositoryIndex) => {
          const linkedWorktrees = repository.worktrees.filter(({ worktree }) => !worktree.isMain);
          const repositoryIsExpanded = expandedRepositories.has(repository.root);
          const visibleWorktrees = repositoryIsExpanded
            ? linkedWorktrees
            : linkedWorktrees.slice(0, VISIBLE_WORKTREE_LIMIT);
          const hiddenWorktreeCount = linkedWorktrees.length - visibleWorktrees.length;
          return (
            <motion.section
              key={repository.root}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.18,
                delay: repositoryIndex * 0.03,
                ease: [0.16, 1, 0.3, 1],
              }}
              className="mb-7"
            >
              <div className="mb-2.5 flex min-w-0 items-end justify-between gap-4 px-0.5">
                <div className="min-w-0">
                  <h3 className="truncate text-body-strong text-primary">
                    {workspaceName(repository.root)}
                  </h3>
                  <p className="mt-0.5 truncate text-caption text-muted">{repository.root}</p>
                </div>
                <span className="shrink-0 pb-0.5 text-caption tabular-nums text-muted">
                  {String(linkedWorktrees.length)}{' '}
                  {linkedWorktrees.length === 1 ? 'worktree' : 'worktrees'}
                </span>
              </div>
              <Card>
                <AnimatePresence initial={false}>
                  {visibleWorktrees.map((details) => {
                    const { worktree } = details;
                    const linkedSessions = linkedSessionsForWorktree(
                      worktree.path,
                      repository.worktrees.map((candidate) => candidate.worktree),
                      sessions,
                    );
                    const branch = repository.branches.local.find(
                      (candidate) => candidate.name === worktree.branch,
                    );
                    const isMerged = branch?.merged === true;
                    const isInUse = !!worktree.path && isWorktreeInUse(worktree.path, sessionCwds);
                    return (
                      <motion.div
                        key={worktree.path}
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                        className="overflow-hidden"
                      >
                        <WorktreeSettingsRow
                          worktree={worktree}
                          pullRequest={details.pullRequest}
                          linkedSessions={linkedSessions}
                          activeAppSessionId={state.activeAppSessionId}
                          isMerged={isMerged}
                          isInUse={isInUse}
                          isExpanded={!!worktree.path && expandedWorktrees.has(worktree.path)}
                          checking={checking}
                          removing={removing}
                          onRequestRemoval={() => {
                            void beginRemoval(repository, details, linkedSessions.length, isMerged);
                          }}
                          onToggle={() => {
                            const path = worktree.path;
                            if (!path || linkedSessions.length === 0) return;
                            setExpandedWorktrees((current) => {
                              const next = new Set(current);
                              if (next.has(path)) next.delete(path);
                              else next.add(path);
                              return next;
                            });
                          }}
                          onOpenChat={(appSessionId) => {
                            // A Project's chat opens its Project, where its steps read in the Project's words.
                            const project = readProjects().projects.find((entry) =>
                              projectChatIds(entry).includes(appSessionId),
                            );
                            if (project) {
                              dispatch({ type: 'OPEN_PROJECT', projectId: project.id });
                            } else {
                              dispatch({ type: 'SET_ACTIVE_SESSION', id: appSessionId });
                            }
                            dispatch({ type: 'TOGGLE_SETTINGS' });
                          }}
                        />
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
                {(hiddenWorktreeCount > 0 || repositoryIsExpanded) && (
                  <button
                    onClick={() => {
                      setExpandedRepositories((current) => {
                        const next = new Set(current);
                        if (repositoryIsExpanded) next.delete(repository.root);
                        else next.add(repository.root);
                        return next;
                      });
                    }}
                    className="flex w-full items-center justify-center px-3 py-2.5 text-label text-muted transition-colors duration-150 hover:bg-elevated hover:text-primary active:bg-active"
                  >
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.span
                        key={repositoryIsExpanded ? 'less' : 'more'}
                        initial={{ opacity: 0, y: 3 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -3 }}
                        transition={{ duration: 0.1 }}
                        className={repositoryIsExpanded ? undefined : 'tabular-nums'}
                      >
                        {repositoryIsExpanded
                          ? 'Show less'
                          : `Show ${String(hiddenWorktreeCount)} more`}
                      </motion.span>
                    </AnimatePresence>
                  </button>
                )}
              </Card>
            </motion.section>
          );
        })
      )}

      <AnimatePresence>
        {confirmation && (
          <WorktreeRemovalDialog
            key={confirmation.details.worktree.path}
            worktree={confirmation.details.worktree}
            changedFileCount={confirmation.changedFileCount}
            linkedSessionCount={confirmation.linkedSessionCount}
            isMerged={confirmation.isMerged}
            isChecking={confirmation.changedFileCount === null}
            isRemoving={removing === confirmation.details.worktree.path}
            onCancel={() => {
              removalCheckRequest.current += 1;
              setChecking(null);
              setConfirmation(null);
            }}
            onConfirm={() => {
              const current = confirmation;
              if (current.changedFileCount === null) return;
              void remove(current.repository, current.details, current.changedFileCount > 0).then(
                (removed) => {
                  if (removed) setConfirmation(null);
                },
              );
            }}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}
