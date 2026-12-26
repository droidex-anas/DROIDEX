import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AlertTriangle, Eye, ChevronRight } from '@droidex/icons';
import { Spinner } from '../ui/Spinner';
import { AnimatePresence, motion } from 'framer-motion';
import { DiffBody, type DiffLineReview } from './DiffBody';
import type { ParsedDiff } from '../../lib/unifiedDiff';
import type { DiffViewMode } from '../../hooks/persistedUiPreferences';
import type { FileDiffEntry } from '../../hooks/useReviewFileDiffs';
import { useVisibleOnce } from '../../hooks/useVisibleOnce';
import type { DiffFile } from '../../types/vcs';
import { FileTypeIcon } from '../FileTypeIcon';
import { FilePreviewPane } from '../files/FilePreviewPane';
import { authorizeFilesRoot } from '../../lib/desktop';
import { displayPath, relativeWorkspaceFilePath } from '../../lib/pathDisplay';
import { toast } from '../../lib/toast';
import { openWorkspaceFile, revealWorkspaceFile } from '../../lib/workspaceFileActions';
import { Row } from '../ui/Row';
import { TRANSITION } from '../../lib/motion';

function fileActionError(error: unknown) {
  toast.error(error instanceof Error ? error.message : 'Could not open this file.');
}

// A binary patch has no textual body, but the current file is still the useful
// thing to inspect: images, PDFs and office documents reuse the same preview
// surface as the Files tab, while opaque formats keep their external actions.
function BinaryWorkspacePreview({
  root,
  path,
  refreshGeneration,
}: {
  root: string;
  path: string;
  refreshGeneration?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const visible = useVisibleOnce(hostRef);
  const [access, setAccess] = useState<{ root: string; token: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setFailed(false);
    authorizeFilesRoot(root)
      .then((token) => {
        if (!cancelled) setAccess({ root, token });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [root, visible]);

  const current = access?.root === root ? access : null;
  let containmentFailed = false;
  let relative = '';
  if (current) {
    try {
      relative = relativeWorkspaceFilePath(path, root);
    } catch {
      containmentFailed = true;
    }
  }
  let content: ReactNode = null;
  if (failed || containmentFailed) {
    content = <div className="p-4 text-body text-pretty text-muted">Binary file not shown</div>;
  } else if (!current) {
    content = visible ? (
      <div
        role="status"
        aria-label="Loading preview"
        className="skeleton-delayed flex flex-1 flex-col gap-3 p-4"
      >
        <div className="skeleton-block h-3 w-40" aria-hidden="true" />
        <div className="skeleton-block flex-1 rounded-lg" aria-hidden="true" />
        <p className="skeleton-slow-note text-caption text-muted">Loading preview…</p>
      </div>
    ) : null;
  } else {
    content = (
      <>
        <div className="shrink-0 px-3 py-1 text-caption text-pretty text-muted">
          Current file on disk, not necessarily the diffed revision
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <FilePreviewPane
            accessToken={current.token}
            relative={relative}
            refreshGeneration={refreshGeneration}
            onOpenExternal={() => {
              void openWorkspaceFile(root, path).catch(fileActionError);
            }}
            onReveal={() => {
              void revealWorkspaceFile(root, path).catch(fileActionError);
            }}
          />
        </div>
      </>
    );
  }
  return (
    <div ref={hostRef} className="flex h-96 flex-col bg-bg">
      {content}
    </div>
  );
}

function DiffSkeletonRows({ widths }: { widths: readonly string[] }) {
  return widths.map((width, index) => (
    <div key={index} className="flex items-center gap-3">
      <div className="skeleton-block h-3 w-8 shrink-0" aria-hidden="true" />
      <div className="skeleton-block h-3" style={{ width }} aria-hidden="true" />
    </div>
  ));
}

// A changeset before it arrives: one file's header over the rows of its diff.
export function DiffListSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading changes"
      className="skeleton-delayed flex h-full flex-col"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 bg-surface px-3">
        <div className="skeleton-block size-4 shrink-0" aria-hidden="true" />
        <div className="skeleton-block h-3 w-40" aria-hidden="true" />
      </div>
      <div className="space-y-2 p-4">
        <DiffSkeletonRows widths={['62%', '84%', '74%', '46%', '78%', '58%']} />
        <p className="skeleton-slow-note pt-3 text-caption text-muted">Loading changes…</p>
      </div>
    </div>
  );
}

export function DiffFileContent({
  entry,
  binary,
  previewRoot,
  previewGeneration,
  path,
  deleted,
  view,
  wrap,
  lineReview,
  parsed,
}: {
  entry: FileDiffEntry | undefined;
  binary: boolean;
  previewRoot?: string;
  previewGeneration?: string;
  path: string;
  deleted: boolean;
  view: DiffViewMode;
  wrap: boolean;
  lineReview?: DiffLineReview;
  parsed?: ParsedDiff;
}): ReactElement {
  switch (entry?.status) {
    case undefined:
    case 'loading':
      return (
        <div
          role="status"
          aria-label="Loading diff"
          className="skeleton-delayed space-y-2 px-4 py-3"
        >
          <DiffSkeletonRows widths={['68%', '82%', '54%', '74%', '46%']} />
        </div>
      );
    case 'failed':
      return (
        <div className="px-2 py-1">
          <Row
            role="status"
            icon={<AlertTriangle className="size-icon-sm text-warning" />}
            label="Couldn't load diff"
          />
        </div>
      );
    case 'loaded':
      if ((binary || entry.binary) && previewRoot && !deleted) {
        return (
          <BinaryWorkspacePreview
            root={previewRoot}
            path={path}
            refreshGeneration={previewGeneration}
          />
        );
      }
      return (
        <DiffBody
          diff={entry.diff}
          view={view}
          binary={binary || entry.binary}
          wrap={wrap}
          lineReview={lineReview}
          parsed={parsed}
        />
      );
  }
}

// One collapsible file in the Review tab: a sticky header (type, path, line
// counts) that toggles the file's diff. The diff is fetched lazily the first
// time the section is opened, so a large changeset stays responsive.
// Memoized with path-taking callbacks: the parent re-renders on every diff
// poll tick, and per-file inline closures would otherwise re-render every
// section and detach/re-attach every callback ref each cycle.
export const DiffFileSection = memo(function DiffFileSection({
  file,
  cwd,
  open,
  active,
  entry,
  view,
  wrap,
  previewRoot,
  previewGeneration,
  onToggle,
  onPreview,
  onSectionRef,
  lineReview,
  parsed,
}: {
  file: DiffFile;
  cwd?: string;
  open: boolean;
  active: boolean;
  entry: FileDiffEntry | undefined;
  view: DiffViewMode;
  wrap: boolean;
  previewRoot?: string;
  previewGeneration?: string;
  onToggle: (path: string) => void;
  onPreview?: (path: string) => void;
  onSectionRef: (path: string, el: HTMLDivElement | null) => void;
  lineReview?: DiffLineReview;
  parsed?: ParsedDiff;
}) {
  const { path } = file;
  const sectionRef = useCallback(
    (el: HTMLDivElement | null) => {
      onSectionRef(path, el);
    },
    [onSectionRef, path],
  );
  const display = displayPath(file.path, cwd);
  const slash = display.lastIndexOf('/');
  const dir = slash >= 0 ? display.slice(0, slash + 1) : '';
  const name = slash >= 0 ? display.slice(slash + 1) : display;
  return (
    <div ref={sectionRef}>
      <div
        className={`group sticky top-0 z-10 flex w-full items-center transition-colors ${
          active ? 'bg-active' : 'bg-surface hover:bg-elevated'
        }`}
      >
        <button
          onClick={() => {
            onToggle(path);
          }}
          title={file.path}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-3 pr-3 text-left"
        >
          <ChevronRight
            className={`size-icon-sm shrink-0 text-muted/60 transition-transform ${open ? 'rotate-90' : ''}`}
          />
          <FileTypeIcon filename={file.path} className="size-icon-sm" />
          <span className="min-w-0 flex-1 truncate text-body">
            {dir && <span className="text-muted">{dir}</span>}
            <span className="text-secondary">{name}</span>
          </span>
          {entry?.loading && (
            <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin-slow text-muted" />
          )}
          <span className="shrink-0 text-caption tabular-nums">
            {file.additions > 0 && (
              <span style={{ color: 'var(--diff-add-fg)' }}>+{file.additions}</span>
            )}{' '}
            {file.deletions > 0 && (
              <span style={{ color: 'var(--diff-del-fg)' }}>−{file.deletions}</span>
            )}
          </span>
        </button>
        {onPreview && file.status !== 'deleted' && (
          <button
            type="button"
            title={`Preview ${name}`}
            aria-label={`Preview ${name}`}
            onClick={(event) => {
              event.stopPropagation();
              onPreview(path);
            }}
            className="mr-2 flex size-control-sm shrink-0 items-center justify-center rounded-md text-muted transition-opacity can-hover:pointer-events-none can-hover:opacity-0 hover:bg-active hover:text-primary group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
          >
            <Eye className="size-icon-sm" />
          </button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          // Enter stays height-free (opacity + slight rise): DiffBody mounts
          // its rows in chunks over several frames, so a measured height
          // animation would target a stale, still-growing height. Exit can
          // animate height because the content is settled by then, and the
          // chunked rows keep the per-frame layout cheap. Long lines scroll
          // here, inside the file, so its header never moves.
          <motion.div
            className="overflow-x-auto"
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ height: 0, opacity: 0, overflow: 'hidden' }}
            transition={TRANSITION.move}
          >
            <DiffFileContent
              entry={entry}
              binary={file.binary}
              previewRoot={previewRoot}
              previewGeneration={previewGeneration}
              path={file.path}
              deleted={file.status === 'deleted'}
              view={view}
              wrap={wrap}
              lineReview={lineReview}
              parsed={parsed}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
