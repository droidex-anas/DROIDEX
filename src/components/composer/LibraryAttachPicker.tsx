import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Books, DesignCanvasFilled, Search } from '@droidex/icons';
import { MAX_LIBRARY_ATTACHMENTS, type ArtifactRecord } from '@droidex/protocol';
import { ArtifactRowsSkeleton } from '../../features/library/ArtifactRowsSkeleton';
import { useCanvasCover } from '../../features/canvas/canvasCovers';
import { artifactFilename, untitledExt } from '../../features/library/artifactFilename';
import { verifyLibraryAttachmentsForSubmit } from '../../features/library/libraryClient';
import { formatRelativeTime } from '../../features/library/libraryFormat';
import {
  stageLibraryArtifacts,
  toLibraryAttachmentRefs,
  useStagedLibraryArtifacts,
} from '../../features/library/stagedLibraryArtifacts';
import { useLibraryObjectUrl } from '../../features/library/useLibrary';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { toast } from '../../lib/toast';
import { FileTypeIcon } from '../FileTypeIcon';
import { Button } from '../ui/Button';
import { FoldChevron } from '../ui/Collapse';
import { EmptyState } from '../ui/EmptyState';
import { Kbd } from '../ui/Kbd';
import { Menu } from '../ui/Menu';
import { PickMark } from '../ui/PickedMark';
import { Picker, usePicker } from '../ui/Picker';
import { SegmentedControl } from '../ui/SegmentedControl';
import { useAttachableArtifacts, type LibraryScope } from './useAttachableArtifacts';
import { useAttachableCanvases, type AttachableCanvas } from './useAttachableCanvases';
import { BackButton } from '../ui/BackButton';

interface LibraryAttachPickerProps {
  /** The draft the files join. The picker is remounted when another chat takes the composer. */
  draftKey: string;
  appSessionId: string | null;
  workspaceCwd?: string | null;
  onBack: () => void;
  close: () => void;
  /** Whether the menu is still open; a closed one goes on running while it fades out. */
  isOpen: () => boolean;
}

type PickerScope = LibraryScope | 'canvases';

const SCOPES = {
  project: { value: 'project', label: 'This project' },
  recent: { value: 'recent', label: 'Recent' },
  canvases: { value: 'canvases', label: 'Canvases' },
} as const;

const SEARCH_PLACEHOLDER: Record<PickerScope, string> = {
  project: 'Search this project’s files…',
  recent: 'Search the Library…',
  canvases: 'Search canvases and designs…',
};

// Every row is mounted. A search reaches the ones past these.
const MAX_ROWS = 200;
const NONE_PICKED: ReadonlyMap<string, ArtifactRecord> = new Map();

/** Which of the files can no longer be read, with why. */
async function findMissing(
  artifacts: readonly ArtifactRecord[],
): Promise<ReadonlyMap<string, string>> {
  const check = await verifyLibraryAttachmentsForSubmit(
    toLibraryAttachmentRefs(artifacts.map((artifact) => ({ artifact }))),
  );
  return check.ok ? new Map() : check.missingById;
}

/** One line of the list, and what picking it takes: a file, or every design of a canvas. */
interface AttachRow {
  key: string;
  artifacts: readonly ArtifactRecord[];
  /** The canvas the line stands for. Its designs follow it once it is open. */
  canvas?: AttachableCanvas;
  /** The canvas is open because the search found designs on it, not its name. */
  held?: boolean;
  /** A design listed under its canvas. */
  nested?: boolean;
}

function fileRow(artifact: ArtifactRecord): AttachRow {
  return { key: artifact.id, artifacts: [artifact] };
}

/** The canvases a search leaves. One found by its designs' names opens to show them. */
function canvasRows(
  canvases: readonly AttachableCanvas[],
  query: string,
  open: ReadonlySet<string>,
): AttachRow[] {
  const needle = query.trim().toLowerCase();
  const rows: AttachRow[] = [];
  for (const canvas of canvases) {
    // Counted between canvases, so an open one never loses its designs.
    if (rows.length >= MAX_ROWS) break;
    const named = canvas.name.toLowerCase().includes(needle);
    const found = named
      ? canvas.designs
      : canvas.designs.filter(({ title }) => title.toLowerCase().includes(needle));
    if (found.length === 0) continue;
    rows.push({ key: canvas.canvasId, artifacts: canvas.designs, canvas, held: !named });
    if (canvas.designs.length > 1 && (!named || open.has(canvas.canvasId)))
      rows.push(...found.map((design) => ({ ...fileRow(design), nested: true })));
  }
  return rows;
}

/** What leads a line, in one column with the search's back arrow: a picture, or the mark of its type. */
function RowPicture({ src, children }: { src: string | null; children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="flex aspect-square w-icon-lg shrink-0 items-center justify-center overflow-hidden rounded-md"
    >
      {src ? <img src={src} alt="" className="size-full object-cover object-top" /> : children}
    </span>
  );
}

function CanvasPicture({ canvasId }: { canvasId: string }) {
  return (
    <RowPicture src={useCanvasCover(canvasId) ?? null}>
      <DesignCanvasFilled className="size-icon-md text-muted" />
    </RowPicture>
  );
}

function FilePicture({
  artifact,
  imageUrl,
}: {
  artifact: ArtifactRecord;
  imageUrl: string | null;
}) {
  return (
    <RowPicture src={imageUrl}>
      {artifact.kind === 'design' ? (
        <DesignCanvasFilled className="size-icon-md text-muted" />
      ) : (
        <FileTypeIcon filename={artifactFilename(artifact)} className="size-icon-md" />
      )}
    </RowPicture>
  );
}

/** How many designs a canvas has. It keeps its place beside a long name, and a press shows them. */
function DesignCount({
  canvas,
  taken,
  open,
  onToggle,
}: {
  canvas: AttachableCanvas;
  taken: number;
  open: boolean;
  /** Absent while a search holds the canvas open. */
  onToggle?: () => void;
}) {
  const { designs } = canvas;
  const some = taken > 0 && taken < designs.length ? `${String(taken)} of ` : '';
  const count = `${some}${String(designs.length)} designs`;
  if (!onToggle) return <span className="shrink-0 text-caption text-muted">{count}</span>;
  return (
    <button
      type="button"
      // The arrows do the same from the search, which keeps the focus.
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className="group touch-target relative flex shrink-0 items-center gap-1 text-caption text-muted transition-colors hover:text-primary"
    >
      {count}
      <FoldChevron open={open} />
    </button>
  );
}

/**
 * The composer's Library: files to attach to the draft, one or several at a
 * time. Attaching puts them in the draft and closes; nothing is sent.
 */
export default function LibraryAttachPicker({
  draftKey,
  appSessionId,
  workspaceCwd = null,
  onBack,
  close,
  isOpen,
}: LibraryAttachPickerProps) {
  const staged = useStagedLibraryArtifacts(draftKey);
  const stagedIds = useMemo(() => new Set(staged.map(({ artifact }) => artifact.id)), [staged]);
  const [scope, setScope] = useState<PickerScope>('project');
  const [query, setQuery] = useState('');
  const [picks, setPicks] = useState(NONE_PICKED);
  const [attaching, setAttaching] = useState(false);
  const [openCanvases, setOpenCanvases] = useState<ReadonlySet<string>>(new Set());
  const files = useAttachableArtifacts({
    appSessionId,
    cwd: workspaceCwd,
    scope: scope === 'project' ? 'project' : 'recent',
    query,
  });
  // Design is a desktop surface; a phone offers files alone.
  const { phone } = useViewportLayout();
  const boards = useAttachableCanvases(!phone);
  const { waiting, failed, retry } = scope === 'canvases' ? boards : files;
  const rows = useMemo(
    () =>
      scope === 'canvases'
        ? canvasRows(boards.canvases, query, openCanvases)
        : files.rows.map(fileRow),
    [scope, boards.canvases, files.rows, query, openCanvases],
  );
  const canvasNames = useMemo(
    () => new Map(boards.canvases.map(({ canvasId, name }) => [canvasId, name])),
    [boards.canvases],
  );
  const canvasNameOf = ({ designLink }: ArtifactRecord) =>
    designLink && canvasNames.get(designLink.canvasId);
  const objectUrl = useLibraryObjectUrl();
  const searchRef = useRef<HTMLInputElement>(null);
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const picker = usePicker(rows.length, rows.at(0)?.held && rows.at(1)?.nested ? 1 : 0, keys);

  // The user can close the menu, or another chat take the composer, while the
  // files are being checked.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Where a line's file is from: the canvas or chat it was made in, or a canvas's one design. */
  const noteOf = ({ canvas, nested, artifacts: [artifact] }: AttachRow) => {
    if (nested) return undefined;
    return canvas ? artifact.title : (canvasNameOf(artifact) ?? artifact.threadTitle);
  };
  const isTaken = ({ id }: ArtifactRecord) => picks.has(id) || stagedIds.has(id);
  const isStaged = ({ artifacts }: AttachRow) => artifacts.every(({ id }) => stagedIds.has(id));

  const toggle = (row: AttachRow) => {
    const free = row.artifacts.filter(({ id }) => !stagedIds.has(id));
    const taken = free.every(({ id }) => picks.has(id));
    setPicks((current) => {
      const next = new Map(current);
      for (const artifact of free) {
        if (taken) next.delete(artifact.id);
        else next.set(artifact.id, artifact);
      }
      return next;
    });
  };

  const setCanvasOpen = (canvasId: string, open: boolean) => {
    setOpenCanvases((current) => {
      const next = new Set(current);
      if (open) next.add(canvasId);
      else next.delete(canvasId);
      return next;
    });
  };

  const showScope = (next: PickerScope) => {
    setScope(next);
    picker.restart();
  };

  const attach = async (artifacts: readonly ArtifactRecord[]) => {
    if (attaching || artifacts.length === 0) return;
    if (staged.length + artifacts.length > MAX_LIBRARY_ATTACHMENTS) {
      toast.error(
        `A message can carry ${String(MAX_LIBRARY_ATTACHMENTS)} Library files. Pick fewer to attach them.`,
      );
      return;
    }
    setAttaching(true);
    try {
      const missing = await findMissing(artifacts);
      if (!mountedRef.current || !isOpen()) return;
      if (missing.size === 1) toast.error([...missing.values()][0]);
      if (missing.size > 1) {
        toast.error(`${String(missing.size)} files are no longer on disk, so they were left out.`);
      }
      const found = artifacts.filter((artifact) => !missing.has(artifact.id));
      if (found.length === 0) return;
      stageLibraryArtifacts(
        draftKey,
        found.map((artifact) => ({
          artifact,
          version: artifact.currentVersion,
          canvasName: canvasNameOf(artifact),
        })),
      );
      close();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not check these files.');
    } finally {
      if (mountedRef.current) setAttaching(false);
    }
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const highlighted = rows.at(picker.active);
    if (event.key === 'Backspace' && !query && !event.repeat) {
      event.preventDefault();
      onBack();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (picks.size > 0) void attach([...picks.values()]);
      else if (highlighted) {
        void attach(highlighted.artifacts.filter(({ id }) => !stagedIds.has(id)));
      }
    } else if (event.key === 'Enter' || (event.key === ' ' && !query)) {
      event.preventDefault();
      if (highlighted) toggle(highlighted);
    } else if (!query && highlighted && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      // As in a tree: right opens a canvas, left closes the one the highlight is in.
      const canvasId =
        highlighted.canvas?.canvasId ?? highlighted.artifacts[0].designLink?.canvasId;
      if (!canvasId || scope !== 'canvases') return;
      event.preventDefault();
      setCanvasOpen(canvasId, event.key === 'ArrowRight');
      picker.move(keys.indexOf(event.key === 'ArrowRight' ? highlighted.key : canvasId));
    }
  };

  let instead: ReactNode = null;
  if (failed !== null) {
    instead = (
      <EmptyState
        icon={Books}
        title={scope === 'canvases' ? 'Could not load your canvases' : 'Could not load the Library'}
        description={failed}
        className="h-full justify-center"
      >
        <Button variant="raised" size="sm" onClick={retry}>
          Retry
        </Button>
      </EmptyState>
    );
  } else if (rows.length === 0 && waiting) {
    instead = <ArtifactRowsSkeleton label="Loading files" rowClassName="h-control-md px-2" />;
  } else if (rows.length === 0) {
    const searched = query.trim();
    const place = scope === 'project' ? (files.projectName ?? 'this project') : 'the Library';
    const empty =
      scope === 'canvases'
        ? {
            title: 'No canvases yet',
            description: 'Designs you make on a canvas will appear here.',
            noMatch: 'No canvas or design has these words.',
          }
        : {
            title: 'No files yet',
            description: `Files saved in ${place} will appear here.`,
            noMatch: `No file in ${place} has these words.`,
          };
    instead = (
      <EmptyState
        icon={searched ? Search : scope === 'canvases' ? DesignCanvasFilled : Books}
        title={searched ? `Nothing matches “${searched}”` : empty.title}
        description={searched ? empty.noMatch : empty.description}
        className="h-full justify-center"
      >
        {scope === 'project' && (
          <Button
            variant="raised"
            size="sm"
            onClick={() => {
              showScope('recent');
              searchRef.current?.focus();
            }}
          >
            {searched ? 'Search the whole Library' : 'Show recent files'}
          </Button>
        )}
      </EmptyState>
    );
  }

  return (
    <Picker state={picker}>
      <Picker.Search
        ref={searchRef}
        value={query}
        aria-label="Search Library artifacts"
        placeholder={SEARCH_PLACEHOLDER[scope]}
        leading={
          // The width of a row's picture, so the search lines up with the names.
          <span className="flex w-icon-lg shrink-0 justify-center">
            <BackButton to="the add menu" onClick={onBack} />
          </span>
        }
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        onKeyDown={onSearchKeyDown}
      >
        <div
          // A click on the switch leaves the search ready to type in; the arrows keep it.
          onClick={(event) => {
            if (event.detail > 0) searchRef.current?.focus();
          }}
        >
          <SegmentedControl<PickerScope>
            label="Library scope"
            value={scope}
            onChange={showScope}
            options={
              phone
                ? [SCOPES.project, SCOPES.recent]
                : [SCOPES.project, SCOPES.recent, SCOPES.canvases]
            }
          />
        </div>
      </Picker.Search>

      <Picker.List
        label="Library artifacts"
        aria-multiselectable="true"
        className="basis-80 overscroll-contain [container-type:inline-size]"
      >
        {instead ??
          rows.map((row, index) => {
            const { canvas, nested = false } = row;
            const [artifact] = row.artifacts;
            const picked = row.artifacts.every(isTaken);
            const expanded = rows.at(index + 1)?.nested === true;
            return (
              <Picker.Option
                key={row.key}
                index={index}
                aria-selected={picked}
                aria-expanded={canvas && canvas.designs.length > 1 ? expanded : undefined}
                disabled={isStaged(row)}
                onSelect={() => {
                  toggle(row);
                }}
              >
                {nested && <span className="w-icon-lg shrink-0" />}
                {canvas ? (
                  <CanvasPicture canvasId={canvas.canvasId} />
                ) : (
                  <FilePicture
                    artifact={artifact}
                    imageUrl={
                      artifact.kind === 'image'
                        ? objectUrl(artifact.id, { version: artifact.currentVersion })
                        : null
                    }
                  />
                )}
                {canvas && canvas.designs.length > 1 ? (
                  <span className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="truncate">{canvas.name}</span>
                    <DesignCount
                      canvas={canvas}
                      taken={row.artifacts.filter(isTaken).length}
                      open={expanded}
                      onToggle={
                        row.held
                          ? undefined
                          : () => {
                              setCanvasOpen(canvas.canvasId, !expanded);
                            }
                      }
                    />
                  </span>
                ) : (
                  <Menu.Text description={noteOf(row)}>
                    {canvas ? canvas.name : artifact.title}
                    {!canvas && <span className="text-muted">{untitledExt(artifact)}</span>}
                  </Menu.Text>
                )}
                <Menu.Meta>
                  {isStaged(row) ? 'Attached' : formatRelativeTime((canvas ?? artifact).updatedAt)}
                </Menu.Meta>
                <PickMark picked={picked} />
              </Picker.Option>
            );
          })}
      </Picker.List>

      <Picker.Footer className="flex items-center justify-between gap-3 py-2 pl-3.5 pr-2">
        <div className="flex min-h-control-sm min-w-0 items-center gap-1.5 text-caption text-muted">
          {picks.size > 0 ? (
            <>
              <span role="status" className="tabular-nums">
                {picks.size} selected
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPicks(NONE_PICKED);
                  searchRef.current?.focus();
                }}
              >
                Clear
              </Button>
            </>
          ) : (
            <>
              <Kbd>↩</Kbd>
              <span className="mr-2">Attach</span>
              <Kbd>⇧↩</Kbd>
              <span className="mr-2">Select several</span>
              {scope === 'canvases' && !query && (
                <>
                  <Kbd>→</Kbd>
                  <span>Show designs</span>
                </>
              )}
            </>
          )}
        </div>
        {picks.size > 0 && (
          <Button
            variant="primary"
            size="sm"
            busy={attaching}
            onClick={() => {
              void attach([...picks.values()]);
            }}
          >
            {picks.size > 1 ? `Attach ${String(picks.size)}` : 'Attach'}
          </Button>
        )}
      </Picker.Footer>
    </Picker>
  );
}
