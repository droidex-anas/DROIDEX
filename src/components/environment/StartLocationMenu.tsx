import { useRef, useState } from 'react';
import { Settings, Worktree, GitBranch, Laptop } from '@droidex/icons';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import type { ChatExecutionMode } from '../../lib/chatWorkspace';
import { worktreeName } from '../../lib/git';
import { searchItems } from '../../lib/searchMatch';
import { workspaceName } from '../../lib/workspaces';
import type { GitWorktree } from '../../types/vcs';
import { useLazyBodyFocus } from './useLazyBodyFocus';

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
  useLazyBodyFocus(rootRef);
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

  // Which row is checked, in the order the rows show; a search shows only the
  // worktrees that match and starts on the first.
  const checks = [
    ...(searching ? [] : [temporarySelected, persistentSelected, onLocal]),
    ...shown.map((w) => w.path === currentPath),
  ];
  const fixed = searching ? 0 : 3;
  const picker = usePicker(checks.length, searching ? 0 : checks.indexOf(true));

  return (
    <div ref={rootRef}>
      <Picker state={picker}>
        {worktrees.length > 0 && (
          <Picker.Search
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder="Search worktrees"
            aria-label="Search worktrees"
          />
        )}
        <Picker.List label="Worktrees" className="max-h-64">
          {!searching && (
            <>
              <Picker.Option
                index={0}
                icon={Worktree}
                checked={temporarySelected}
                onSelect={() => {
                  onTemporaryWorktree();
                  close();
                }}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">Temporary worktree</span>
                  <Menu.Description className="truncate">
                    Auto-cleaned when no work remains
                  </Menu.Description>
                </span>
              </Picker.Option>
              <Picker.Option
                index={1}
                icon={GitBranch}
                checked={persistentSelected}
                onSelect={() => {
                  onPersistentWorktree();
                  close();
                }}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">Persistent worktree</span>
                  <Menu.Description className="truncate">
                    Auto-named branch; stays until you remove it
                  </Menu.Description>
                </span>
              </Picker.Option>
              <Picker.Option
                index={2}
                icon={Laptop}
                checked={onLocal}
                disabled={!mainCheckout}
                onSelect={() => {
                  if (mainCheckout) startIn(mainCheckout.path, mainCheckout.branch);
                }}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">Work locally</span>
                  <Menu.Description className="truncate">
                    {mainCheckout
                      ? `${mainCheckout.branch ?? 'detached'} · main checkout`
                      : 'Loading main checkout…'}
                  </Menu.Description>
                </span>
              </Picker.Option>
            </>
          )}
          {searching && shown.length === 0 && <Menu.Note>No worktrees match</Menu.Note>}
          {shown.map((w, index) => (
            <Picker.Option
              key={w.path}
              index={fixed + index}
              icon={Worktree}
              checked={currentPath === w.path}
              onSelect={() => {
                if (w.path) startIn(w.path, w.branch ?? undefined);
              }}
            >
              <span className="min-w-0 flex-1 truncate text-secondary">{worktreeName(w)}</span>
            </Picker.Option>
          ))}
        </Picker.List>
        <Picker.Footer>
          <Picker.Action
            icon={Settings}
            onClick={() => {
              onOpenSettings();
              close();
            }}
          >
            Worktree settings…
          </Picker.Action>
        </Picker.Footer>
      </Picker>
    </div>
  );
}
