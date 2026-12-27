import { useEffect, useState } from 'react';
import { DiffFileContent } from '../../components/environment/DiffFileSection';
import { ChangeCount } from '../../components/transcript/ChangeCount';
import { Row } from '../../components/ui/Row';
import { useReviewDiff } from '../../hooks/useReviewDiff';
import { useReviewFileDiffs } from '../../hooks/useReviewFileDiffs';
import type { DiffFile } from '../../types/vcs';
import { PanelSection, PanelText } from './PanelSection';
import type { OwnCheckout, WorkerCheckout } from './useWorkerCheckout';

const FIRST_FILES = 8;

/** What the worker changed, each file opening its diff; nothing while it has changed nothing. */
export function WorkerChanges({
  checkout,
  onOpenFile,
}: {
  checkout: WorkerCheckout;
  onOpenFile: (path: string) => void;
}) {
  const [all, setAll] = useState(false);
  const { files, gone } = checkout;
  if (gone)
    return (
      <PanelSection title="Changes">
        <PanelText muted>The checkout is no longer there</PanelText>
      </PanelSection>
    );
  if (files.length === 0) return null;
  const shown = all ? files : files.slice(0, FIRST_FILES);
  return (
    <PanelSection title="Changes" count={files.length}>
      <ul className="flex flex-col">
        {shown.map((file) => (
          <li key={file.path}>
            <ChangedFileRow
              file={file}
              onOpen={() => {
                onOpenFile(file.path);
              }}
            />
          </li>
        ))}
      </ul>
      {shown.length < files.length && (
        <Row
          label={<span className="text-muted">Show all {files.length}</span>}
          onClick={() => {
            setAll(true);
          }}
        />
      )}
    </PanelSection>
  );
}

/** A changed file: its folder muted, its name whole, and its added and removed lines. */
export function ChangedFileRow({
  file,
  onOpen,
}: {
  file: Pick<DiffFile, 'path'> & Partial<DiffFile>;
  onOpen?: () => void;
}) {
  const { additions = 0, deletions = 0 } = file;
  const counts = (additions > 0 || deletions > 0) && (
    <span className="flex gap-1">
      {additions > 0 && <ChangeCount tone="add" value={additions} />}
      {deletions > 0 && <ChangeCount tone="del" value={deletions} />}
    </span>
  );
  const label = <FileName path={file.path} />;
  if (!onOpen) return <Row label={label} meta={counts || undefined} />;
  return (
    <Row
      label={label}
      meta={counts || undefined}
      aria-label={`Open the diff of ${file.path}`}
      onClick={onOpen}
    />
  );
}

// The folder gives way first, so the name is cut only when it alone is too long.
function FileName({ path }: { path: string }) {
  const cut = path.lastIndexOf('/') + 1;
  return (
    <span title={path} className="flex min-w-0">
      {cut > 0 && <span className="min-w-0 truncate text-muted">{path.slice(0, cut)}</span>}
      <span className="max-w-full shrink-0 truncate">{path.slice(cut)}</span>
    </span>
  );
}

/** One changed file's diff in the worker's checkout, as Review draws it. */
export function WorkerFileDiff({ checkout, path }: { checkout: OwnCheckout; path: string }) {
  const { cwd, baseCommit } = checkout;
  const basis = { since: baseCommit };
  const { files, fileVersions, loadingList, failed } = useReviewDiff(cwd, 'worktree', true, basis);
  const { entries, ensure } = useReviewFileDiffs(cwd, 'worktree', false, fileVersions, basis);
  const file = files.find((candidate) => candidate.path === path);
  const listed = file !== undefined;
  const renamedFrom = file?.status === 'renamed' ? fileVersions.get(path)?.oldPath : undefined;
  useEffect(() => {
    if (listed) ensure(path);
  }, [listed, ensure, path]);
  if (!listed && !loadingList)
    return (
      <div className="px-2 pt-3">
        <PanelText muted>
          {failed ? 'Couldn’t load this file’s changes.' : 'This file has no changes now.'}
        </PanelText>
      </div>
    );
  return (
    <div data-testid="project-worker-diff" className="min-h-0 flex-1 overflow-auto">
      {renamedFrom && (
        <div className="px-2 pt-2">
          <PanelText muted>Renamed from {renamedFrom}</PanelText>
        </div>
      )}
      <DiffFileContent
        entry={entries[path]}
        binary={file?.binary ?? false}
        previewRoot={cwd}
        path={path}
        deleted={file?.status === 'deleted'}
        view="unified"
        wrap
      />
    </div>
  );
}
