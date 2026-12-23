import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Books, Search, X } from '@droidex/icons';
import type { ArtifactKind, ArtifactRecord, ProjectView } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Select } from '../../components/ui/Select';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../components/ui/cn';
import {
  loadLibraryView,
  saveLibraryView,
  type LibraryView,
} from '../../hooks/persistedUiPreferences';
import { ArtifactCard } from './ArtifactCard';
import { ArtifactListRow } from './ArtifactListRow';
import { searchLibraryArtifacts } from './libraryClient';
import { ARTIFACT_KIND_META, isUpload, listedKind } from './libraryFormat';

interface ArtifactsSectionProps {
  changesOnly: boolean;
  /** The Library's section switch, which leads the filter bar. */
  sections: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  artifacts: readonly ArtifactRecord[];
  totalCount?: number;
  totalActiveCount?: number;
  totalArchivedCount?: number;
  projects: readonly ProjectView[];
  objectUrl: (id: string, options?: { version?: number; download?: boolean }) => string | null;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onTogglePin: (artifact: ArtifactRecord) => void;
  onAddToChat: (artifact: ArtifactRecord) => void;
  onDeleteArtifact: (artifact: ArtifactRecord) => void;
}

type TypeFilter = 'all' | Exclude<ArtifactKind, 'change'>;

const TYPE_ORDER: Exclude<ArtifactKind, 'change'>[] = ['doc', 'table', 'image', 'design', 'file'];
// What a Type choice lists. All is the work itself: uploads are only found
// under Files, so pasted screenshots don't crowd out what agents made.
function matchesType(item: ArtifactRecord, type: TypeFilter): boolean {
  return type === 'all' ? !isUpload(item) : listedKind(item) === type;
}

export function ArtifactsSection({
  changesOnly,
  sections,
  scrollRef,
  artifacts,
  totalCount,
  totalActiveCount,
  totalArchivedCount,
  projects,
  objectUrl,
  onOpenArtifact,
  onTogglePin,
  onAddToChat,
  onDeleteArtifact,
}: ArtifactsSectionProps) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [projectFilter, setProjectFilter] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [view, setView] = useState<LibraryView>(loadLibraryView);

  const { localActiveCount, localArchivedCount, localListedCount } = useMemo(() => {
    let active = 0;
    let archived = 0;
    // What the unfiltered view shows: uploads live under Files only.
    let listed = 0;
    for (const item of artifacts) {
      if (item.archived) archived += 1;
      else active += 1;
      if (!item.archived && (changesOnly || matchesType(item, 'all'))) listed += 1;
    }
    return { localActiveCount: active, localArchivedCount: archived, localListedCount: listed };
  }, [artifacts, changesOnly]);
  const activeCount = Math.max(localActiveCount, totalActiveCount ?? 0);
  const archivedCount = Math.max(localArchivedCount, totalArchivedCount ?? 0);
  const hasUncappedItems =
    (!showArchived && localListedCount === 0 && activeCount > 0) ||
    (artifacts.length === 0 && (totalCount ?? 0) > 0);

  const projectNames = useMemo(() => {
    const names = new Map(projects.map((project) => [project.id, project.name]));
    for (const item of artifacts) {
      if (item.projectId && item.projectTitle && !names.has(item.projectId)) {
        names.set(item.projectId, item.projectTitle);
      }
    }
    return names;
  }, [projects, artifacts]);

  const searchHaystacks = useMemo(() => {
    const index = new Map<string, string>();
    for (const item of artifacts) {
      index.set(
        item.id,
        [
          item.title,
          item.previewText,
          item.projectId ? projectNames.get(item.projectId) : item.projectTitle,
          item.threadTitle ?? '',
          item.modelId ?? '',
          item.authorKind === 'agent' && item.provider ? PROVIDER_LABELS[item.provider] : '',
          item.authorKind === 'user' ? 'You' : 'Agent',
          ...item.tags,
        ]
          .join(' ')
          .toLowerCase(),
      );
    }
    return index;
  }, [artifacts, projectNames]);

  const searching = query.trim() !== '';
  const hasFilters = searching || typeFilter !== 'all' || projectFilter !== '';

  // Query SQLite directly whenever filters or search are active so artifacts beyond
  // the bounded snapshot window remain discoverable.
  const [remoteState, setRemoteState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; key: string; rows: ArtifactRecord[] }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const [retryNonce, setRetryNonce] = useState(0);
  const searchSeqRef = useRef(0);
  const needsRemote = hasFilters || showArchived || hasUncappedItems;
  // Rows answer the filters that asked for them; older rows wait out the next answer unused.
  const remoteKey = JSON.stringify([
    changesOnly,
    query.trim(),
    typeFilter,
    projectFilter,
    showArchived,
  ]);
  const remoteResults =
    remoteState.status === 'ready' && remoteState.key === remoteKey ? remoteState.rows : null;
  const remotePending = needsRemote && !remoteResults && remoteState.status !== 'error';

  useEffect(() => {
    if (!needsRemote) {
      searchSeqRef.current += 1;
      setRemoteState({ status: 'idle' });
      return;
    }
    const seq = ++searchSeqRef.current;
    setRemoteState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));
    const delayMs = query.trim() ? 150 : 0;
    const timer = window.setTimeout(() => {
      let typeQuery: Parameters<typeof searchLibraryArtifacts>[0] = { kind: 'change' };
      if (!changesOnly) {
        typeQuery =
          typeFilter === 'all'
            ? { excludeKind: 'change', uploads: 'exclude' }
            : { kind: typeFilter, uploads: 'as-files' };
      }
      void searchLibraryArtifacts({
        ...(query.trim() ? { query: query.trim() } : {}),
        ...typeQuery,
        ...(projectFilter ? { projectId: projectFilter } : {}),
        ...(showArchived ? { includeArchived: true } : {}),
      })
        .then((rows) => {
          if (searchSeqRef.current === seq)
            setRemoteState({ status: 'ready', key: remoteKey, rows });
        })
        .catch((cause: unknown) => {
          if (searchSeqRef.current === seq) {
            setRemoteState({
              status: 'error',
              message: cause instanceof Error ? cause.message : 'Could not load artifacts.',
            });
          }
        });
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    artifacts,
    changesOnly,
    needsRemote,
    projectFilter,
    query,
    remoteKey,
    retryNonce,
    showArchived,
    typeFilter,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const localFiltered = artifacts.filter((item) => {
      if (!showArchived && item.archived) return false;
      if (!changesOnly && !matchesType(item, typeFilter)) return false;
      if (projectFilter && item.projectId !== projectFilter) return false;
      if (!q) return true;
      return searchHaystacks.get(item.id)?.includes(q) ?? false;
    });

    if (!remoteResults || !needsRemote) return localFiltered;

    const merged = new Map<string, ArtifactRecord>();
    for (const item of remoteResults) {
      if (changesOnly ? item.kind !== 'change' : item.kind === 'change') continue;
      if (!changesOnly && !matchesType(item, typeFilter)) continue;
      if (!showArchived && item.archived) continue;
      merged.set(item.id, item);
    }
    for (const item of localFiltered) {
      if (!merged.has(item.id)) merged.set(item.id, item);
    }
    return [...merged.values()].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
    );
  }, [
    artifacts,
    changesOnly,
    showArchived,
    typeFilter,
    projectFilter,
    searchHaystacks,
    query,
    remoteResults,
    needsRemote,
  ]);

  const clearFilters = () => {
    setQuery('');
    setTypeFilter('all');
    setProjectFilter('');
  };

  const changeView = (next: LibraryView) => {
    setView(next);
    saveLibraryView(next);
  };

  if (artifacts.length === 0 && (totalCount ?? 0) === 0) {
    return (
      <div className="space-y-6">
        <div className="flex items-center">{sections}</div>
        <EmptyState
          icon={Books}
          title={changesOnly ? 'No changes yet' : 'No artifacts yet'}
          description={
            changesOnly
              ? 'Saved branches and pull requests will appear here.'
              : 'Use New to start a doc or sheet. Files saved by your agents and designs saved in Canvas appear here automatically.'
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {sections}
        <div className="min-w-48 flex-1">
          <Input
            variant="compact"
            aria-label={changesOnly ? 'Search changes' : 'Search artifacts'}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            placeholder={changesOnly ? 'Search changes…' : 'Search titles, agents and chats…'}
            leading={<Search className="mr-2 size-icon-sm" aria-hidden="true" />}
            actions={
              query ? (
                <Tooltip label="Clear search">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={X}
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery('');
                    }}
                  />
                </Tooltip>
              ) : undefined
            }
          />
        </div>

        {!changesOnly && (
          <Select
            label="Type"
            value={typeFilter}
            options={[
              { value: 'all', label: 'All types' },
              ...TYPE_ORDER.map((kind) => ({
                value: kind,
                label: ARTIFACT_KIND_META[kind].plural,
              })),
            ]}
            onChange={setTypeFilter}
            className="w-32"
          />
        )}

        {projectNames.size > 0 && (
          <Select
            label="Project"
            value={projectFilter}
            options={[
              { value: '', label: 'All projects' },
              ...Array.from(projectNames, ([value, label]) => ({ value, label })),
            ]}
            onChange={setProjectFilter}
            className="w-40"
          />
        )}

        {archivedCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={showArchived}
            onClick={() => {
              setShowArchived((prev) => !prev);
            }}
          >
            {showArchived ? 'Hide archived' : `Archived (${String(archivedCount)})`}
          </Button>
        )}

        <SegmentedControl<LibraryView>
          label="Layout"
          size="sm"
          value={view}
          onChange={changeView}
          options={[
            { value: 'grid', label: 'Grid' },
            { value: 'list', label: 'List' },
          ]}
        />
      </div>

      {filtered.length === 0 && needsRemote && remoteState.status === 'error' ? (
        <EmptyState
          icon={Books}
          title={changesOnly ? 'Could not load changes' : 'Could not load artifacts'}
          description={remoteState.message}
        >
          <Button
            variant="secondary"
            onClick={() => {
              setRetryNonce((n) => n + 1);
            }}
          >
            Retry
          </Button>
        </EmptyState>
      ) : filtered.length === 0 && remotePending ? (
        <div role="status" aria-label="Loading artifacts" className="space-y-3">
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="h-12 animate-pulse rounded-lg bg-surface" />
          ))}
        </div>
      ) : !hasFilters && filtered.length === 0 ? (
        <EmptyState
          icon={Books}
          title={changesOnly ? 'No active changes' : 'No active artifacts'}
          description="Select Archived to see saved items."
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Search}
          title={changesOnly ? 'No matching changes' : 'No matching artifacts'}
          description="Try widening your search or clearing the active filters."
        >
          <Button variant="secondary" onClick={clearFilters}>
            Clear filters
          </Button>
        </EmptyState>
      ) : (
        <ArtifactGallery
          artifacts={filtered}
          view={view}
          capDays={!searching}
          projectNames={projectNames}
          label={changesOnly ? 'Changes' : 'Artifacts'}
          scrollRef={scrollRef}
          objectUrl={objectUrl}
          onOpenArtifact={onOpenArtifact}
          onTogglePin={onTogglePin}
          onAddToChat={onAddToChat}
          onDeleteArtifact={onDeleteArtifact}
        />
      )}
    </div>
  );
}

function startOfDay(at: number) {
  return new Date(at).setHours(0, 0, 0, 0);
}

const PINNED_DAY = -1;
// About six a day before the rest folds away, rounded to whole grid rows so a
// day never ends on a lone card.
const DAY_PREVIEW = 6;
const CARD_MIN_WIDTH = 160;
const GRID_GAP = 16;

function dayTitle(day: number, today: number): string {
  if (day === PINNED_DAY) return 'Pinned';
  if (day === today) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === yesterday.getTime()) return 'Yesterday';
  return new Date(day).toLocaleDateString(undefined, {
    month: 'long',
    day: 'numeric',
    ...(new Date(day).getFullYear() !== new Date(today).getFullYear() ? { year: 'numeric' } : {}),
  });
}

interface DayGroup {
  day: number;
  items: ArtifactRecord[];
}

function dayGroups(items: readonly ArtifactRecord[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const item of items) {
    const day = item.pinned ? PINNED_DAY : startOfDay(item.updatedAt);
    const last = groups.at(-1);
    if (last?.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

type GalleryRow =
  | { kind: 'day'; key: string; day: number; title: string; hidden: number; expanded: boolean }
  | { kind: 'items'; key: string; items: ArtifactRecord[] };

function galleryRows(
  groups: readonly DayGroup[],
  columns: number,
  preview: number | null,
  expanded: ReadonlySet<number>,
): GalleryRow[] {
  const today = startOfDay(Date.now());
  const rows: GalleryRow[] = [];
  for (const { day, items } of groups) {
    const limit = preview === null || day === PINNED_DAY ? items.length : preview;
    const open = expanded.has(day) || limit >= items.length;
    const shown = open ? items : items.slice(0, limit);
    rows.push({
      kind: 'day',
      key: `day:${String(day)}`,
      day,
      title: dayTitle(day, today),
      hidden: items.length - limit,
      expanded: open,
    });
    for (let at = 0; at < shown.length; at += columns) {
      const slice = shown.slice(at, at + columns);
      rows.push({ kind: 'items', key: slice[0].id, items: slice });
    }
  }
  return rows;
}

function ArtifactGallery({
  artifacts,
  view,
  capDays,
  scrollRef,
  objectUrl,
  onOpenArtifact,
  onTogglePin,
  onAddToChat,
  onDeleteArtifact,
  projectNames,
  label,
}: Omit<
  ArtifactsSectionProps,
  'changesOnly' | 'projects' | 'sections' | 'totalCount' | 'totalActiveCount' | 'totalArchivedCount'
> & {
  view: LibraryView;
  capDays: boolean;
  projectNames: ReadonlyMap<string, string>;
  label: string;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width: 0, margin: 0 });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  // After mount, once the page around the gallery has its scroller; the list draws nothing before.
  useEffect(() => {
    const grid = gridRef.current;
    const scroll = scrollRef.current;
    if (!grid || !scroll) return;
    const measure = () => {
      const { width, top } = grid.getBoundingClientRect();
      const margin = top - scroll.getBoundingClientRect().top + scroll.scrollTop;
      setLayout((prev) =>
        prev.width === width && prev.margin === margin ? prev : { width, margin },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild);
    return () => {
      observer.disconnect();
    };
  }, [scrollRef]);

  const columns =
    view === 'list'
      ? 1
      : Math.min(
          6,
          Math.max(2, Math.floor((layout.width + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP))),
        );
  const preview = capDays ? columns * Math.max(1, Math.round(DAY_PREVIEW / columns)) : null;
  const groups = useMemo(() => dayGroups(artifacts), [artifacts]);
  const rows = useMemo(
    () => galleryRows(groups, columns, preview, expanded),
    [groups, columns, preview, expanded],
  );
  const cardWidth = (layout.width - GRID_GAP * (columns - 1)) / columns;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => rows[index].key,
    scrollMargin: layout.margin,
    estimateSize: (index) =>
      rows[index].kind === 'items' && view === 'grid' ? (cardWidth * 10) / 16 + 56 : 36,
    overscan: 2,
  });

  const toggleDay = (day: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(day)) next.add(day);
      return next;
    });
  };

  return (
    <div
      ref={gridRef}
      role="region"
      aria-label={`${label} gallery`}
      className="relative"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index];
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            className={cn(
              'absolute inset-x-0 top-0',
              row.kind === 'day' && 'pt-2',
              row.kind === 'items' && view === 'grid' && 'pb-4',
            )}
            style={{ transform: `translateY(${String(virtualRow.start - layout.margin)}px)` }}
          >
            {row.kind === 'day' ? (
              <SectionHeader
                title={row.title}
                className={view === 'list' ? 'px-3' : undefined}
                action={
                  row.hidden > 0 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-expanded={row.expanded}
                      onClick={() => {
                        toggleDay(row.day);
                      }}
                    >
                      {row.expanded ? 'Show less' : `Show ${String(row.hidden)} more`}
                    </Button>
                  ) : undefined
                }
              />
            ) : view === 'list' ? (
              row.items.map((artifact) => (
                <ArtifactListRow
                  key={artifact.id}
                  artifact={artifact}
                  projectTitle={
                    artifact.projectId
                      ? projectNames.get(artifact.projectId)
                      : artifact.projectTitle
                  }
                  objectUrl={
                    artifact.kind === 'image'
                      ? objectUrl(artifact.id, { version: artifact.currentVersion })
                      : null
                  }
                  onOpen={onOpenArtifact}
                  onTogglePin={onTogglePin}
                  onAddToChat={onAddToChat}
                  onDelete={onDeleteArtifact}
                />
              ))
            ) : (
              <div
                className="grid gap-4"
                style={{ gridTemplateColumns: `repeat(${String(columns)},minmax(0,1fr))` }}
              >
                {row.items.map((artifact) => (
                  <ArtifactCard
                    key={artifact.id}
                    artifact={artifact}
                    projectTitle={
                      artifact.projectId
                        ? projectNames.get(artifact.projectId)
                        : artifact.projectTitle
                    }
                    objectUrl={
                      artifact.kind === 'image' || artifact.ext === '.xlsx'
                        ? objectUrl(artifact.id, { version: artifact.currentVersion })
                        : null
                    }
                    onOpen={onOpenArtifact}
                    onTogglePin={onTogglePin}
                    onAddToChat={onAddToChat}
                    onDelete={onDeleteArtifact}
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
