import { useEffect, useRef, useState } from 'react';
import { Check, Search, Settings } from '@droidex/icons';
import { Input } from '../ui/Field';
import { WorktreeIcon } from '../icons/WorktreeIcon';
import { GitBranchIcon } from './GithubIcons';
import { LocalGlyph } from './StartLocationGlyph';
import type { ChatExecutionMode } from '../../lib/chatWorkspace';
import { worktreeName } from '../../lib/git';
import { searchItems } from '../../lib/searchMatch';
import { workspaceName } from '../../lib/workspaces';
import { FOCUSABLE_SELECTOR } from '../../lib/focusTrap';
import type { GitWorktree } from '../../types/vcs';

const ITEM_HOVER = 'hover:bg-elevated dark:hover:bg-active';

// Where the composer's chat runs: an automatically named worktree, the main
// checkout, or one of the repository's other worktrees, which search narrows.
export function StartLocationMenu({
  onClose,
  mainCheckout,
  worktrees,
  currentPath,
  executionMode,
  onTemporaryWorktree,
  onPersistentWorktree,
  onStartIn,
  onOpenSettings,
}: {
  onClose: () => void;
  mainCheckout: { path: string; branch?: string } | null;
  worktrees: GitWorktree[];
  currentPath: string;
  executionMode: ChatExecutionMode;
  onTemporaryWorktree: () => void;
  onPersistentWorktree: () => void;
  onStartIn: (path: string, branch: string | undefined, executionMode: 'local') => void;
  onOpenSettings: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // The popover's focus scan runs against the loading shell before this lazy
  // body exists. If focus is still on the panel, hand it to the first action;
  // focus anywhere else means the user already chose where it belongs.
  useEffect(() => {
    const panel = rootRef.current?.closest('[role="dialog"]');
    if (!(panel instanceof HTMLElement) || document.activeElement !== panel) return;
    const first = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).find(
      (element) => element.tabIndex >= 0,
    );
    first?.focus({ preventScroll: true });
  }, []);
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const shown = searchItems(query, worktrees, (w) => [
    worktreeName(w),
    workspaceName(w.path ?? ''),
  ]);
  const temporarySelected = executionMode === 'worktree';
  const persistentSelected = executionMode === 'persistent-worktree';
  const onLocal =
    executionMode === 'local' && !!mainCheckout && !worktrees.some((w) => w.path === currentPath);

  const close = () => {
    setQuery('');
    onClose();
  };
  const startIn = (path: string, branch: string | undefined) => {
    onStartIn(path, branch, 'local');
    close();
  };

  return (
    <div ref={rootRef}>
      {worktrees.length > 0 && (
        <div className="flex items-center gap-2 bg-bg/40 px-2.5 py-2">
          <Search className="size-icon-sm shrink-0 text-muted" />
          <Input
            variant="embedded"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              const top = shown.at(0);
              if (e.key !== 'Enter' || !searching || !top?.path) return;
              e.preventDefault();
              startIn(top.path, top.branch ?? undefined);
            }}
            placeholder="Search worktrees"
            aria-label="Search worktrees"
          />
        </div>
      )}
      <div className="max-h-64 overflow-y-auto py-1">
        {!searching && (
          <>
            <button
              onClick={() => {
                onTemporaryWorktree();
                close();
              }}
              aria-pressed={temporarySelected}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
            >
              <WorktreeIcon className="size-icon-sm shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-primary">Temporary worktree</span>
                <span className="block truncate text-caption text-muted">
                  Auto-cleaned when no work remains
                </span>
              </span>
              {temporarySelected && (
                <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
              )}
            </button>
            <button
              onClick={() => {
                onPersistentWorktree();
                close();
              }}
              aria-pressed={persistentSelected}
              className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
            >
              <GitBranchIcon size={14} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-primary">Persistent worktree</span>
                <span className="block truncate text-caption text-muted">
                  Auto-named branch; stays until you remove it
                </span>
              </span>
              {persistentSelected && (
                <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
              )}
            </button>
            <button
              onClick={() => {
                if (mainCheckout) startIn(mainCheckout.path, mainCheckout.branch);
                else close();
              }}
              disabled={!mainCheckout}
              aria-pressed={onLocal}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors enabled:hover:bg-elevated enabled:dark:hover:bg-active disabled:opacity-50"
            >
              <LocalGlyph className="size-icon-sm shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-primary">Work locally</span>
                <span className="block truncate text-caption text-muted">
                  {mainCheckout
                    ? `${mainCheckout.branch ?? 'detached'} · main checkout`
                    : 'Loading main checkout…'}
                </span>
              </span>
              {onLocal && (
                <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
              )}
            </button>
          </>
        )}
        {searching && shown.length === 0 && (
          <p className="px-2.5 py-1.5 text-body text-muted">No worktrees match</p>
        )}
        {shown.map((w) => (
          <button
            key={w.path}
            onClick={() => {
              if (w.path) startIn(w.path, w.branch ?? undefined);
            }}
            aria-pressed={currentPath === w.path}
            className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors ${ITEM_HOVER}`}
          >
            <WorktreeIcon className="size-icon-sm shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate text-body text-secondary">
              {worktreeName(w)}
            </span>
            {currentPath === w.path && (
              <Check aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
            )}
          </button>
        ))}
      </div>
      <div className="bg-bg/40 p-1.5">
        <button
          onClick={() => {
            onOpenSettings();
            close();
          }}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-body text-primary transition-colors ${ITEM_HOVER}`}
        >
          <Settings className="size-icon-sm shrink-0 text-muted" />
          Worktree settings…
        </button>
      </div>
    </div>
  );
}
