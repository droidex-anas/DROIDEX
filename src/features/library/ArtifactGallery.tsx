import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ArtifactRecord } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { cn } from '../../components/ui/cn';
import type { LibraryView } from '../../hooks/persistedUiPreferences';
import { ArtifactCard } from './ArtifactCard';
import { ArtifactListRow } from './ArtifactListRow';

export interface ArtifactActions {
  objectUrl: (id: string, options?: { version?: number; download?: boolean }) => string | null;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onTogglePin: (artifact: ArtifactRecord) => void;
  onAddToChat: (artifact: ArtifactRecord) => void;
  onDeleteArtifact: (artifact: ArtifactRecord) => void;
}

export interface ArtifactGalleryProps extends ArtifactActions {
  artifacts: readonly ArtifactRecord[];
  view: LibraryView;
  /** Heads the cards by day; a list names each row's time instead. */
  groupByDay: boolean;
  /** Folds a long day's cards behind "Show more". */
  capDays: boolean;
  /** What a row's middle column names. */
  place: 'project' | 'chat';
  projectNames: ReadonlyMap<string, string>;
  label: string;
  scrollRef: RefObject<HTMLDivElement | null>;
}

const LIST_ROW_HEIGHT = 48;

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

function flatRows(items: readonly ArtifactRecord[], columns: number): GalleryRow[] {
  const rows: GalleryRow[] = [];
  for (let at = 0; at < items.length; at += columns) {
    const slice = items.slice(at, at + columns);
    rows.push({ kind: 'items', key: slice[0].id, items: slice });
  }
  return rows;
}

/** The files as a list of rows or a grid of cards, mounting only what is near the window. */
export function ArtifactGallery({
  artifacts,
  view,
  groupByDay,
  capDays,
  place,
  projectNames,
  label,
  scrollRef,
  objectUrl,
  onOpenArtifact,
  onTogglePin,
  onAddToChat,
  onDeleteArtifact,
}: ArtifactGalleryProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width: 0, margin: 0 });
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set());
  const measure = useCallback(() => {
    const grid = gridRef.current;
    const scroll = scrollRef.current;
    if (!grid || !scroll) return;
    const { width, top } = grid.getBoundingClientRect();
    const margin = top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    setLayout((prev) =>
      prev.width === width && prev.margin === margin ? prev : { width, margin },
    );
  }, [scrollRef]);
  // The page's scroller is an ancestor, so its ref can still be empty here on
  // the first mount. The observer reports once more before paint, when it is set.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => {
      observer.disconnect();
    };
  }, [measure]);
  // What sits above the gallery can grow, such as the folders, and moves it down.
  useEffect(() => {
    const page = scrollRef.current?.firstElementChild;
    if (!page) return;
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => {
      observer.disconnect();
    };
  }, [measure, scrollRef]);

  const columns =
    view === 'list'
      ? 1
      : Math.min(
          6,
          Math.max(2, Math.floor((layout.width + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP))),
        );
  const preview = capDays ? columns * Math.max(1, Math.round(DAY_PREVIEW / columns)) : null;
  const groups = useMemo(() => (groupByDay ? dayGroups(artifacts) : []), [artifacts, groupByDay]);
  const rows = useMemo(
    () =>
      groupByDay ? galleryRows(groups, columns, preview, expanded) : flatRows(artifacts, columns),
    [artifacts, groupByDay, groups, columns, preview, expanded],
  );
  const cardWidth = (layout.width - GRID_GAP * (columns - 1)) / columns;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey: (index) => rows[index].key,
    scrollMargin: layout.margin,
    estimateSize: (index) => {
      if (rows[index].kind === 'day') return 36;
      return view === 'grid' ? (cardWidth * 10) / 16 + 56 : LIST_ROW_HEIGHT;
    },
    overscan: 2,
  });

  const titleOfProject = (artifact: ArtifactRecord) =>
    artifact.projectId ? projectNames.get(artifact.projectId) : artifact.projectTitle;

  const actions = {
    onOpen: onOpenArtifact,
    onTogglePin,
    onAddToChat,
    onDelete: onDeleteArtifact,
  };
  const fileUrl = (artifact: ArtifactRecord) =>
    objectUrl(artifact.id, { version: artifact.currentVersion });
  const listRow = (artifact: ArtifactRecord) => (
    <ArtifactListRow
      key={artifact.id}
      artifact={artifact}
      place={place}
      projectTitle={titleOfProject(artifact)}
      objectUrl={artifact.kind === 'image' ? fileUrl(artifact) : null}
      {...actions}
    />
  );
  const card = (artifact: ArtifactRecord) => (
    <ArtifactCard
      key={artifact.id}
      artifact={artifact}
      projectTitle={titleOfProject(artifact)}
      objectUrl={artifact.kind === 'image' || artifact.ext === '.xlsx' ? fileUrl(artifact) : null}
      {...actions}
    />
  );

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
      className={cn(
        'relative [container-type:inline-size]',
        // The rows' highlight hangs out, so their pictures line up with the headings.
        view === 'list' && '-mx-2',
      )}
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
            {row.kind === 'day' && (
              <SectionHeader
                title={row.title}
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
            )}
            {row.kind === 'items' && view === 'list' && row.items.map(listRow)}
            {row.kind === 'items' && view === 'grid' && (
              <div
                className="grid gap-4"
                style={{ gridTemplateColumns: `repeat(${String(columns)},minmax(0,1fr))` }}
              >
                {row.items.map(card)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
