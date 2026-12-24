import { FolderOpen, X } from '@droidex/icons';
import { revealAttachment } from '../../lib/desktop';
import { fileSummary } from '../../lib/fileKind';
import { displayPath } from '../../lib/pathDisplay';
import type { DetachedFocus } from '../../lib/reviewFocus';
import { toast } from '../../lib/toast';
import { openWorkspaceFile, revealWorkspaceFile } from '../../lib/workspaceFileActions';
import { DiffLines } from '../DiffView';
import { FileTypeIcon } from '../FileTypeIcon';
import { FilePreviewBody } from '../files/FilePreviewPane';
import { Button } from '../ui/Button';
import { PanelHeader } from '../ui/PanelHeader';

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
      : fileSummary(name, focus.content?.totalSize ?? 0);
  const outside = focus.kind === 'preview' && focus.root === null;
  const fileRoot = focus.kind === 'preview' ? (focus.root ?? cwd) : cwd;
  const openExternal = () => {
    void openWorkspaceFile(fileRoot, path).catch(showFileActionError);
  };
  const reveal = () => {
    const revealed = outside ? revealAttachment(path) : revealWorkspaceFile(fileRoot, path);
    void revealed.catch(showFileActionError);
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader
        className="bg-surface"
        leading={<FileTypeIcon filename={path} className="size-icon-md shrink-0" />}
        title={name}
      >
        <span className="truncate text-caption tabular-nums text-muted">{note}</span>
        {focus.kind === 'change' && (
          <span className="shrink-0 text-caption tabular-nums">
            <span style={{ color: 'var(--diff-add-fg)' }}>+{focus.change.added}</span>{' '}
            <span style={{ color: 'var(--diff-del-fg)' }}>−{focus.change.removed}</span>
          </span>
        )}
        {focus.kind === 'preview' && (
          <Button
            variant="ghost"
            size="sm"
            icon={FolderOpen}
            title="Show in folder"
            aria-label="Show in folder"
            onClick={reveal}
          />
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          title="Close"
          aria-label="Close"
          onClick={onClose}
        />
      </PanelHeader>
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
              onOpenExternal={outside ? undefined : openExternal}
              onReveal={reveal}
            />
          </div>
        )}
      </div>
    </div>
  );
}
