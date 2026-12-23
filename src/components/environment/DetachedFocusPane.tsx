import { X } from '@droidex/icons';
import type { FileChange } from '../../lib/diff';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { displayPath } from '../../lib/pathDisplay';
import { toast } from '../../lib/toast';
import { openWorkspaceFile, revealWorkspaceFile } from '../../lib/workspaceFileActions';
import { DiffLines } from '../DiffView';
import { FileTypeIcon } from '../FileTypeIcon';
import { FilePreviewBody } from '../files/FilePreviewPane';

// A focus request that no git scope could satisfy still lands somewhere
// useful: the change captured in the transcript, or the file on disk.
export type DetachedFocus =
  | { kind: 'change'; change: FileChange }
  | {
      kind: 'preview';
      path: string;
      root?: string;
      fallbackRoot?: string;
      content: FilePreviewPayload | null;
    };

function showFileActionError(error: unknown) {
  toast.error(error instanceof Error ? error.message : 'Could not open this file.');
}

export function DetachedFocusPane({
  focus,
  cwd,
  onClose,
}: {
  focus: DetachedFocus;
  cwd: string;
  onClose: () => void;
}) {
  const path = focus.kind === 'change' ? focus.change.path : focus.path;
  const label = displayPath(path, cwd);
  const name = label.split(/[\\/]/).pop() ?? label;
  const note =
    focus.kind === 'change'
      ? 'Change captured during the turn'
      : 'Snapshot of the file on disk when opened';
  const fileRoot = focus.kind === 'preview' ? (focus.root ?? cwd) : cwd;
  const openExternal = () => {
    void openWorkspaceFile(fileRoot, path).catch(showFileActionError);
  };
  const reveal = () => {
    void revealWorkspaceFile(fileRoot, path).catch(showFileActionError);
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 bg-surface px-3">
        <FileTypeIcon filename={path} className="size-icon-sm shrink-0" />
        <span className="shrink-0 text-label text-secondary">{name}</span>
        <span className="min-w-0 flex-1 truncate text-caption text-muted">{note}</span>
        {focus.kind === 'change' && (
          <span className="shrink-0 text-caption tabular-nums">
            <span style={{ color: 'var(--diff-add-fg)' }}>+{focus.change.added}</span>{' '}
            <span style={{ color: 'var(--diff-del-fg)' }}>−{focus.change.removed}</span>
          </span>
        )}
        <button
          type="button"
          onClick={onClose}
          title="Close"
          aria-label="Close"
          className="flex size-control-sm shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-elevated hover:text-primary"
        >
          <X className="size-icon-sm" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {focus.kind === 'change' ? (
          <div className="h-full overflow-auto py-1">
            <DiffLines ops={focus.change.ops} />
          </div>
        ) : focus.content === null ? (
          <div role="status" aria-label="Loading file" className="skeleton-delayed space-y-2 p-4">
            {(['52%', '86%', '72%', '64%', '90%', '48%', '76%'] as const).map((width, index) => (
              <div key={index} className="flex items-center gap-3">
                <div className="skeleton-block h-3 w-8 shrink-0" aria-hidden="true" />
                <div className="skeleton-block h-3" style={{ width }} aria-hidden="true" />
              </div>
            ))}
            <p className="skeleton-slow-note pt-2 text-caption text-muted">Loading file…</p>
          </div>
        ) : (
          <div className="h-full min-h-0 overflow-hidden">
            <FilePreviewBody
              payload={focus.content}
              fileName={name}
              onOpenExternal={openExternal}
              onReveal={reveal}
            />
          </div>
        )}
      </div>
    </div>
  );
}
