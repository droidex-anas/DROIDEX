import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  PanelLeft,
  RefreshCw,
  X,
} from '@droidex/icons';
import { Spinner } from '../ui/Spinner';
import {
  authorizeFilesRoot,
  isRemoteClient,
  listDirectory,
  openFileDefault,
  revealFile,
} from '../../lib/desktop';
import { useViewportLayout } from '../../hooks/useViewportLayout';

import type { FilesEntry, FilesListing } from '../../lib/desktopContract';
import { pathFileName } from '../../lib/pathDisplay';
import { toast } from '../../lib/toast';
import { FileTypeIcon } from '../FileTypeIcon';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { WorkspaceHeaderButton } from '../WorkspaceHeaderButton';
import { FilePreviewPane } from './FilePreviewPane';
import { navigateTree } from './treeNavigation';
import { TRANSITION } from '../../lib/motion';
import { PanelHeader } from '../ui/PanelHeader';
import { rowFill } from '../ui/Row';

const FILE_TREE_ID = 'files-workspace-tree';

interface VisibleEntry extends FilesEntry {
  relative: string;
  depth: number;
}

function normalizeRelative(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function joinRelative(parent: string, name: string): string {
  return normalizeRelative(parent ? `${parent}/${name}` : name);
}

// Display-only join: unlike joinRelative, the root keeps its absolute form
// (leading slash, drive prefix) instead of being normalized away.
function fullDisplayPath(root: string, relative: string): string {
  return `${root.replace(/\\/g, '/').replace(/\/+$/g, '')}/${relative}`;
}

export function FilesWorkspace({
  root,
  selectedPath,
  onSelectPath,
}: {
  root: string;
  selectedPath?: string;
  onSelectPath: (relative: string) => void;
}) {
  const [listings, setListings] = useState<Partial<Record<string, FilesListing>>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [authorization, setAuthorization] = useState({ root: '', accessToken: '' });
  const [authorizationAttempt, setAuthorizationAttempt] = useState(0);
  const [previewRefresh, setPreviewRefresh] = useState(0);
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  // On a phone the tree and the preview are two screens: a file pushes its
  // preview, and Back returns to the tree.
  const { phone } = useViewportLayout();
  // The laptop's Finder and editor are out of reach from a Remote client.
  const opensLocally = !isRemoteClient();
  const [focusedPath, setFocusedPath] = useState<string>();
  const treeRef = useRef<HTMLDivElement>(null);
  const treeScrollTop = useRef(0);
  const treeFocusAfterPreview = useRef<string | undefined>(undefined);
  const treeToggleRef = useRef<HTMLButtonElement>(null);
  const focusedRowRef = useRef<HTMLElement | null>(null);
  const rootVersionRef = useRef(0);
  const accessToken = authorization.root === root ? authorization.accessToken : '';

  useLayoutEffect(() => {
    rootVersionRef.current += 1;
  }, [root]);

  const load = useCallback(
    async (relative: string, force = false) => {
      const key = normalizeRelative(relative);
      if (!accessToken || (!force && key in listings)) return;
      const requestVersion = rootVersionRef.current;
      setLoading((current) => new Set(current).add(key));
      setErrors((current) =>
        Object.fromEntries(Object.entries(current).filter(([k]) => k !== key)),
      );
      try {
        const listing = await listDirectory(accessToken, key);
        if (rootVersionRef.current !== requestVersion) return;
        setListings((current) => ({ ...current, [key]: listing }));
      } catch (reason) {
        if (rootVersionRef.current !== requestVersion) return;
        setErrors((current) => ({
          ...current,
          [key]: reason instanceof Error ? reason.message : String(reason),
        }));
      } finally {
        if (rootVersionRef.current === requestVersion) {
          setLoading((current) => {
            const next = new Set(current);
            next.delete(key);
            return next;
          });
        }
      }
    },
    [accessToken, listings],
  );

  useEffect(() => {
    let cancelled = false;
    setListings({});
    setExpanded(new Set(['']));
    setLoading(new Set());
    setErrors({});
    setAuthorization({ root: '', accessToken: '' });
    if (!root.trim()) {
      setErrors({ '': 'This session has no workspace folder.' });
      return;
    }
    // The token is kept even when the first listing fails, so Refresh can retry it.
    void authorizeFilesRoot(root)
      .then((token) => {
        if (cancelled) return;
        setAuthorization({ root, accessToken: token });
        return listDirectory(token, '').then((listing) => {
          if (!cancelled) setListings({ '': listing });
        });
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setErrors({ '': reason instanceof Error ? reason.message : String(reason) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [root, authorizationAttempt]);

  // Reloads every open folder in place and drops the cached listings of
  // closed ones, so they load fresh when opened again.
  const refresh = () => {
    setPreviewRefresh((generation) => generation + 1);
    if (!accessToken) {
      setAuthorizationAttempt((attempt) => attempt + 1);
      return;
    }
    setListings((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => expanded.has(key))),
    );
    for (const key of expanded) void load(key, true);
  };

  const visible = useMemo(() => {
    const rows: VisibleEntry[] = [];
    const visit = (parent: string, depth: number) => {
      for (const entry of listings[parent]?.entries ?? []) {
        const relative = joinRelative(parent, entry.name);
        rows.push({ ...entry, relative, depth });
        if (entry.kind === 'directory' && expanded.has(relative)) {
          visit(relative, depth + 1);
        }
      }
    };
    visit('', 0);
    return rows;
  }, [expanded, listings]);

  const tabbablePath =
    visible.find((entry) => entry.relative === focusedPath)?.relative ??
    visible.find((entry) => entry.relative === selectedPath)?.relative ??
    visible[0]?.relative;

  const focusRow = (path: string) => {
    const row = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
    ).find((element) => element.dataset.path === path);
    row?.focus();
  };

  const focusNearestVisibleRow = (path: string) => {
    while (path) {
      if (visible.some((entry) => entry.relative === path)) {
        focusRow(path);
        return true;
      }
      path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    }
    if (!tabbablePath) return false;
    focusRow(tabbablePath);
    return true;
  };

  useLayoutEffect(() => {
    const previous = focusedRowRef.current;
    if (
      treeCollapsed ||
      !previous ||
      previous.isConnected ||
      document.activeElement !== document.body
    )
      return;
    focusedRowRef.current = null;
    focusNearestVisibleRow(previous.dataset.path ?? '');
  });

  const toggleDirectory = (relative: string) => {
    const willExpand = !expanded.has(relative);
    setExpanded((current) => {
      const next = new Set(current);
      if (willExpand) next.add(relative);
      else next.delete(relative);
      return next;
    });
    if (willExpand) void load(relative);
  };

  const relative = selectedPath ?? '';
  const focusTreeAfterPreviewClose = () => {
    if (treeCollapsed) {
      treeToggleRef.current?.focus();
      return;
    }
    if (!focusNearestVisibleRow(relative)) treeRef.current?.focus();
  };

  const fileName = relative ? pathFileName(relative) : '';
  // A bare `/` or drive-letter root has no file name; show the root itself.
  const rootName = pathFileName(root) || root;
  const crumbs = relative ? [rootName, ...relative.split('/')] : rootName ? [rootName] : [];

  const handleOpenExternal = useCallback(() => {
    if (!accessToken || !relative) return;
    void openFileDefault(accessToken, relative).catch((reason: unknown) =>
      toast.error(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [accessToken, relative]);

  const handleReveal = useCallback(() => {
    if (!accessToken || !relative) return;
    void revealFile(accessToken, relative).catch((reason: unknown) =>
      toast.error(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [accessToken, relative]);

  const rootListing = listings[''];
  const phonePreview = phone && relative !== '';
  // Back from the phone preview remounts the rows in the same commit; the
  // scroll offset is reapplied before paint, so the tree returns exactly
  // where the user left it.
  useLayoutEffect(() => {
    if (phonePreview || !treeRef.current) return;
    treeRef.current.scrollTop = treeScrollTop.current;
    // Back from the phone preview: the rows remount in this same commit, so
    // the focus closePreview asked for lands here, once they exist.
    const wanted = treeFocusAfterPreview.current;
    if (wanted === undefined) return;
    treeFocusAfterPreview.current = undefined;
    if (!focusNearestVisibleRow(wanted)) treeRef.current.focus();
  }, [phonePreview]);
  const closePreview = () => {
    if (phone) treeFocusAfterPreview.current = relative;
    else focusTreeAfterPreviewClose();
    onSelectPath('');
  };

  return (
    <div className="files-workspace flex h-full min-h-0 bg-bg">
      {/* Always mounted so the collapse animation can run: while collapsed the
          tree is inert and hidden from assistive technology immediately, not
          only after the exit finishes. A phone shows it full width, or not at
          all while a preview is open. */}
      <motion.section
        id={FILE_TREE_ID}
        initial={false}
        animate={
          phone
            ? undefined
            : {
                width: treeCollapsed ? 0 : '34%',
                minWidth: treeCollapsed ? 0 : 150,
                opacity: treeCollapsed ? 0 : 1,
              }
        }
        transition={TRANSITION.move}
        inert={!phone && treeCollapsed}
        aria-hidden={!phone && treeCollapsed}
        className={`flex h-full shrink-0 flex-col overflow-hidden bg-surface ${
          phone ? `flex-1 ${phonePreview ? 'hidden' : ''}` : ''
        }`}
      >
        <PanelHeader
          leading={<FileTypeIcon filename={root} isDirectory expanded className="size-icon-sm" />}
          title={<span title={root}>{rootName}</span>}
        >
          <WorkspaceHeaderButton label="Refresh files" icon={RefreshCw} onClick={refresh} />
        </PanelHeader>
        {!rootListing && !errors[''] ? (
          <div
            role="status"
            aria-label="Loading files"
            className="skeleton-delayed min-h-0 flex-1 space-y-1 overflow-auto px-3 py-2"
          >
            {(['58%', '74%', '46%', '68%', '52%', '64%'] as const).map((width, index) => (
              <div key={index} className="flex h-control-sm items-center gap-2 px-1.5">
                <div className="skeleton-block size-4 shrink-0" aria-hidden="true" />
                <div className="skeleton-block h-3" style={{ width }} aria-hidden="true" />
              </div>
            ))}
            <p className="skeleton-slow-note px-1.5 pt-2 text-caption text-muted">Loading files…</p>
          </div>
        ) : (
          <>
            <div
              ref={treeRef}
              tabIndex={-1}
              className="min-h-0 flex-1 overflow-auto pb-1 pl-2 pr-0.5"
              role="tree"
              aria-label="Session files"
              onScroll={(event) => {
                treeScrollTop.current = event.currentTarget.scrollTop;
              }}
              onFocus={(event) => {
                const row = event.target.closest<HTMLElement>('[role="treeitem"]');
                if (row) {
                  focusedRowRef.current = row;
                  setFocusedPath(row.dataset.path);
                }
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  focusedRowRef.current = null;
                }
              }}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                const path =
                  event.target instanceof HTMLElement
                    ? event.target.closest<HTMLElement>('[role="treeitem"]')?.dataset.path
                    : undefined;
                if (!path) return;
                const action = navigateTree(visible, path, expanded, event.key);
                if (!action) return;
                event.preventDefault();
                if (action.type === 'toggle') toggleDirectory(action.path);
                else focusRow(action.path);
              }}
            >
              {errors[''] && (
                <p role="alert" className="px-2 py-3 text-body text-danger">
                  {errors['']}
                </p>
              )}
              {/* A phone preview hides the tree; mounting every expanded row
                  anyway costs the whole forest on each keystroke of large
                  projects. Expansion lives in state, the scroll offset in
                  treeScrollTop, so Back restores both. */}
              {!phonePreview &&
                visible.map((entry) => (
                  <FileTreeRow
                    key={entry.relative}
                    entry={entry}
                    selected={entry.relative === relative}
                    expanded={expanded.has(entry.relative)}
                    loading={loading.has(entry.relative)}
                    error={errors[entry.relative]}
                    tabIndex={entry.relative === tabbablePath ? 0 : -1}
                    onClick={() => {
                      setFocusedPath(entry.relative);
                      if (entry.kind === 'directory') toggleDirectory(entry.relative);
                      else onSelectPath(entry.relative);
                    }}
                  />
                ))}
            </div>
            {rootListing?.capped && (
              <p className="shrink-0 px-3 py-2 text-caption tabular-nums text-warning">
                Showing {rootListing.entries.length} of {rootListing.totalSeen} entries.
              </p>
            )}
          </>
        )}
      </motion.section>

      <section className={`flex min-w-0 flex-1 flex-col ${phone && !phonePreview ? 'hidden' : ''}`}>
        <PanelHeader
          leading={
            phone
              ? relative && (
                  <div className="flex min-w-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="md"
                      icon={ChevronLeft}
                      aria-label="Back to files"
                      onClick={closePreview}
                      className="touch-target"
                    />
                    <FileTypeIcon filename={fileName} className="size-icon-sm shrink-0" />
                    <span className="min-w-0 truncate text-label text-primary">{fileName}</span>
                  </div>
                )
              : relative && (
                  <div className="flex h-control-sm min-w-0 items-center gap-2 rounded-md bg-elevated pl-2 pr-1">
                    <FileTypeIcon filename={fileName} className="size-icon-sm" />
                    <span className="min-w-0 truncate text-label text-primary">{fileName}</span>
                    <button
                      type="button"
                      aria-label="Close file"
                      title="Close file"
                      onClick={closePreview}
                      className="flex size-control-sm shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-active hover:text-primary"
                    >
                      <X className="size-icon-sm" />
                    </button>
                  </div>
                )
          }
        >
          {relative && opensLocally && (
            <>
              <WorkspaceHeaderButton
                label="Open externally"
                icon={ExternalLink}
                onClick={handleOpenExternal}
              />
              <WorkspaceHeaderButton
                label="Reveal in Finder / Explorer"
                icon={FolderOpen}
                onClick={handleReveal}
              />
            </>
          )}
        </PanelHeader>
        <div className="flex h-control-sm shrink-0 items-center gap-1 pl-3 pr-1">
          <nav
            className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-caption"
            aria-label="File path"
            title={relative ? fullDisplayPath(root, relative) : root}
          >
            {crumbs.map((segment, index) => {
              const isLast = index === crumbs.length - 1;
              return (
                <span
                  key={`${String(index)}-${segment}`}
                  className="flex min-w-0 items-center gap-1"
                >
                  {index > 0 && <ChevronRight className="h-2.5 w-2.5 shrink-0 text-muted/50" />}
                  <span className={`truncate ${isLast ? 'text-primary' : 'max-w-32 text-muted'}`}>
                    {segment}
                  </span>
                </span>
              );
            })}
          </nav>
          {!phone && (
            <Tooltip label={treeCollapsed ? 'Show file tree' : 'Hide file tree'} placement="bottom">
              <Button
                ref={treeToggleRef}
                variant="ghost"
                size="sm"
                icon={PanelLeft}
                aria-label={treeCollapsed ? 'Show file tree' : 'Hide file tree'}
                aria-expanded={!treeCollapsed}
                aria-controls={FILE_TREE_ID}
                onClick={() => {
                  setTreeCollapsed((current) => !current);
                }}
              />
            </Tooltip>
          )}
        </div>
        <FilePreviewPane
          accessToken={accessToken}
          relative={relative}
          refreshGeneration={previewRefresh}
          {...(opensLocally ? { onOpenExternal: handleOpenExternal, onReveal: handleReveal } : {})}
        />
      </section>
    </div>
  );
}

function FileTreeRow({
  entry,
  selected,
  expanded,
  loading,
  error,
  tabIndex,
  onClick,
}: {
  entry: VisibleEntry;
  selected: boolean;
  expanded: boolean;
  loading: boolean;
  error?: string;
  tabIndex: number;
  onClick: () => void;
}) {
  const chevron =
    entry.kind !== 'directory' ? null : loading ? (
      <Spinner className="size-icon-sm motion-safe:animate-spin-slow" />
    ) : (
      <ChevronRight
        className={`h-3 w-3 transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
      />
    );
  return (
    <>
      <button
        type="button"
        role="treeitem"
        data-path={entry.relative}
        tabIndex={tabIndex}
        aria-level={entry.depth + 1}
        aria-selected={selected}
        aria-expanded={entry.kind === 'directory' ? expanded : undefined}
        onClick={onClick}
        title={entry.relative}
        className={`file-tree-row flex h-control-sm w-full select-none items-center gap-2 pr-2 text-left text-body transition-colors ${rowFill(selected)} ${
          selected ? 'text-primary' : 'text-secondary hover:text-primary'
        }`}
        style={{ paddingLeft: `${String(6 + entry.depth * 14)}px` }}
      >
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{chevron}</span>
        <FileTypeIcon
          filename={entry.name}
          isDirectory={entry.kind === 'directory'}
          expanded={expanded}
          className="size-icon-sm"
        />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      </button>
      {error && (
        <p
          className="truncate py-1 pr-2 text-caption text-danger"
          style={{ paddingLeft: `${String(26 + entry.depth * 14)}px` }}
          title={error}
        >
          {error}
        </p>
      )}
    </>
  );
}
