import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Books, Search, X } from '@droidex/icons';
import type {
  ArtifactDateFilter,
  ArtifactKind,
  ArtifactRecord,
  ProjectView,
  ProviderKind,
} from '@droidex/protocol';
import { PROVIDER_LABELS } from '../providers/providerIdentity';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Input } from '../../components/ui/Field';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Select } from '../../components/ui/Select';
import { Tooltip } from '../../components/ui/Tooltip';
import { ArtifactCard } from './ArtifactCard';
import { searchLibraryArtifacts } from './libraryClient';
import { ARTIFACT_KIND_META } from './libraryFormat';

interface ArtifactsSectionProps {
  changesOnly: boolean;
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

type KindFilter = 'all' | Exclude<ArtifactKind, 'change'>;

const KIND_ORDER: Exclude<ArtifactKind, 'change'>[] = ['doc', 'table', 'image', 'design', 'file'];

function withinDateFilter(
  timestampMs: number,
  filter: ArtifactDateFilter,
  now: number,
  todayStart: number,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'today') return startOfDay(timestampMs) === todayStart;
  const ageMs = now - timestampMs;
  if (filter === 'week') return ageMs <= 7 * 86_400_000;
  return ageMs <= 30 * 86_400_000;
}

export function ArtifactsSection({
  changesOnly,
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
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [projectFilter, setProjectFilter] = useState('');
  const [harnessFilter, setHarnessFilter] = useState('');
  const [dateFilter, setDateFilter] = useState<ArtifactDateFilter>('all');
  const [showArchived, setShowArchived] = useState(false);

  const { localActiveCount, localArchivedCount } = useMemo(() => {
    let active = 0;
    let archived = 0;
    for (const item of artifacts) {
      if (item.archived) archived += 1;
      else active += 1;
    }
    return { localActiveCount: active, localArchivedCount: archived };
  }, [artifacts]);
  const activeCount = Math.max(localActiveCount, totalActiveCount ?? 0);
  const archivedCount = Math.max(localArchivedCount, totalArchivedCount ?? 0);
  const hasUncappedItems =
    (!showArchived && localActiveCount === 0 && activeCount > 0) ||
    (artifacts.length === 0 && (totalCount ?? 0) > 0);

  const projectNames = useMemo(() => {
    const names = new Map(projects.map((project) => [project.id, project.title]));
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

  const hasFilters =
    query.trim() !== '' ||
    kindFilter !== 'all' ||
    projectFilter !== '' ||
    harnessFilter !== '' ||
    dateFilter !== 'all';

  // Query SQLite directly whenever filters or search are active so artifacts beyond
  // the bounded snapshot window remain discoverable.
  const [remoteState, setRemoteState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; rows: ArtifactRecord[] }
    | { status: 'error'; message: string }
  >({ status: 'idle' });
  const [retryNonce, setRetryNonce] = useState(0);
  const searchSeqRef = useRef(0);
  const needsRemote = hasFilters || showArchived || hasUncappedItems;
  const remoteResults = remoteState.status === 'ready' ? remoteState.rows : null;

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
      const targetKind: ArtifactKind | undefined = changesOnly
        ? 'change'
        : kindFilter === 'all'
          ? undefined
          : kindFilter;
      const excludeKind: ArtifactKind | undefined =
        !changesOnly && !targetKind ? 'change' : undefined;
      const targetProvider =
        harnessFilter && harnessFilter !== 'user' ? (harnessFilter as ProviderKind) : undefined;
      void searchLibraryArtifacts({
        ...(query.trim() ? { query: query.trim() } : {}),
        ...(targetKind ? { kind: targetKind } : {}),
        ...(excludeKind ? { excludeKind } : {}),
        ...(projectFilter ? { projectId: projectFilter } : {}),
        ...(targetProvider ? { provider: targetProvider } : {}),
        ...(dateFilter !== 'all' ? { dateRange: dateFilter } : {}),
        ...(showArchived ? { includeArchived: true } : {}),
      })
        .then((rows) => {
          if (searchSeqRef.current === seq) setRemoteState({ status: 'ready', rows });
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
    dateFilter,
    harnessFilter,
    kindFilter,
    needsRemote,
    projectFilter,
    query,
    retryNonce,
    showArchived,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const now = dateFilter === 'all' ? 0 : Date.now();
    const todayStart = dateFilter === 'today' ? startOfDay(now) : 0;
    const localFiltered = artifacts.filter((item) => {
      if (!showArchived && item.archived) return false;
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (projectFilter && item.projectId !== projectFilter) return false;
      if (harnessFilter === 'user' && item.authorKind !== 'user') return false;
      if (
        harnessFilter &&
        harnessFilter !== 'user' &&
        (item.authorKind !== 'agent' || item.provider !== harnessFilter)
      ) {
        return false;
      }
      if (!withinDateFilter(item.updatedAt, dateFilter, now, todayStart)) return false;
      if (!q) return true;
      return searchHaystacks.get(item.id)?.includes(q) ?? false;
    });

    if (!remoteResults || !needsRemote) return localFiltered;

    const merged = new Map<string, ArtifactRecord>();
    for (const item of remoteResults) {
      if (changesOnly ? item.kind !== 'change' : item.kind === 'change') continue;
      if (!showArchived && item.archived) continue;
      if (harnessFilter === 'user' && item.authorKind !== 'user') continue;
      if (
        harnessFilter &&
        harnessFilter !== 'user' &&
        (item.authorKind !== 'agent' || item.provider !== harnessFilter)
      ) {
        continue;
      }
      if (!withinDateFilter(item.updatedAt, dateFilter, now, todayStart)) continue;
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
    kindFilter,
    projectFilter,
    searchHaystacks,
    harnessFilter,
    dateFilter,
    query,
    remoteResults,
    needsRemote,
  ]);

  const clearFilters = () => {
    setQuery('');
    setKindFilter('all');
    setProjectFilter('');
    setHarnessFilter('');
    setDateFilter('all');
  };

  const harnessOptions = useMemo(() => {
    const providers = new Set<ProviderKind>();
    for (const item of artifacts) {
      if (item.authorKind === 'agent' && item.provider) providers.add(item.provider);
    }
    return [
      { value: '', label: 'All authors' },
      { value: 'user', label: 'Created by you' },
      ...Array.from(providers).map((provider) => ({
        value: provider,
        label: PROVIDER_LABELS[provider],
      })),
    ];
  }, [artifacts]);

  if (artifacts.length === 0 && (totalCount ?? 0) === 0) {
    return (
      <EmptyState
        icon={Books}
        title={changesOnly ? 'No changes yet' : 'No artifacts yet'}
        description={
          changesOnly
            ? 'Saved branches and pull requests will appear here.'
            : 'Use New to start a doc or sheet. Files saved by your agents and designs saved in Canvas appear here automatically.'
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Filter & search bar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-56 flex-1">
            <Input
              variant="compact"
              aria-label={changesOnly ? 'Search changes' : 'Search artifacts'}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder={changesOnly ? 'Search changes…' : 'Search titles, agents, and projects…'}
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

          {projectNames.size > 0 && (
            <Select
              label="Filter by project"
              value={projectFilter}
              options={[
                { value: '', label: 'All projects' },
                ...Array.from(projectNames, ([value, label]) => ({ value, label })),
              ]}
              onChange={setProjectFilter}
              className="w-40"
            />
          )}

          <Select
            label="Filter by author"
            value={harnessFilter}
            options={harnessOptions}
            onChange={setHarnessFilter}
            className="w-36"
          />

          <Select
            label="Filter by date"
            value={dateFilter}
            options={[
              { value: 'all', label: 'All time' },
              { value: 'today', label: 'Today' },
              { value: 'week', label: 'Past 7 days' },
              { value: 'month', label: 'Past 30 days' },
            ]}
            onChange={setDateFilter}
            className="w-36"
          />
        </div>

        {(!changesOnly || archivedCount > 0 || (hasFilters && filtered.length > 0)) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {!changesOnly && (
              <SegmentedControl<KindFilter>
                label="Filter artifacts by type"
                size="sm"
                value={kindFilter}
                onChange={setKindFilter}
                options={[
                  { value: 'all', label: 'All' },
                  ...KIND_ORDER.map((kind) => ({
                    value: kind,
                    label: ARTIFACT_KIND_META[kind].plural,
                  })),
                ]}
              />
            )}

            <div className="flex items-center gap-2">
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
              {hasFilters && filtered.length > 0 && (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </div>
          </div>
        )}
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
      ) : !hasFilters &&
        filtered.length === 0 &&
        hasUncappedItems &&
        remoteState.status !== 'ready' ? (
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

interface GalleryRow {
  heading?: string;
  items: ArtifactRecord[];
}

function galleryRows(items: readonly ArtifactRecord[], columns: number): GalleryRow[] {
  const today = startOfDay(Date.now());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const rows: GalleryRow[] = [];
  let previous: number | undefined;
  for (const item of items) {
    const day = item.pinned ? -1 : startOfDay(item.updatedAt);
    const last = rows.at(-1);
    if (day !== previous) {
      const heading =
        day === -1
          ? 'Pinned'
          : day === today
            ? 'Today'
            : day === yesterday.getTime()
              ? 'Yesterday'
              : new Date(day).toLocaleDateString(undefined, {
                  month: 'long',
                  day: 'numeric',
                  ...(new Date(day).getFullYear() !== new Date(today).getFullYear()
                    ? { year: 'numeric' }
                    : {}),
                });
      rows.push({ heading, items: [item] });
    } else if (!last || last.items.length === columns) rows.push({ items: [item] });
    else last.items.push(item);
    previous = day;
  }
  return rows;
}

function ArtifactGallery({
  artifacts,
  scrollRef,
  objectUrl,
  onOpenArtifact,
  onTogglePin,
  onAddToChat,
  onDeleteArtifact,
  projectNames,
  label,
}: Omit<ArtifactsSectionProps, 'changesOnly' | 'projects'> & {
  projectNames: ReadonlyMap<string, string>;
  label: string;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width: 0, margin: 0 });
  useLayoutEffect(() => {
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
  const columns = layout.width >= 800 ? 3 : layout.width >= 520 ? 2 : 1;
  const rows = useMemo(() => galleryRows(artifacts, columns), [artifacts, columns]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => rows[index].items[0].id,
    scrollMargin: layout.margin,
    estimateSize: (index) =>
      (((layout.width - 24 * (columns - 1)) / columns) * 9) / 16 +
      84 +
      (rows[index].heading ? 28 : 0),
    overscan: 2,
  });
  return (
    <div
      ref={gridRef}
      role="region"
      aria-label={`${label} gallery`}
      className="relative"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((row) => {
        const { heading, items } = rows[row.index];
        return (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute inset-x-0 top-0 pb-6"
            style={{ transform: `translateY(${String(row.start - layout.margin)}px)` }}
          >
            {heading && <SectionHeader title={heading} />}
            <div
              className="grid gap-6"
              style={{ gridTemplateColumns: `repeat(${String(columns)},minmax(0,1fr))` }}
            >
              {items.map((artifact) => (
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
          </div>
        );
      })}
    </div>
  );
}
