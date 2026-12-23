import { useEffect, useMemo, useRef, useState } from 'react';
import type { ArtifactKind, ArtifactRecord, ArtifactSortBy } from '@droidex/protocol';
import { artifactSearchText } from './artifactSearchText';
import { searchLibraryArtifacts } from './libraryClient';
import { isUpload, listedKind } from './libraryFormat';
import { NO_PROJECT } from './projectFolders';

export type TypeFilter = 'all' | Exclude<ArtifactKind, 'change'>;

export interface ArtifactFilters {
  changesOnly: boolean;
  /** Trimmed. */
  query: string;
  type: TypeFilter;
  /** A project's id, NO_PROJECT, or '' for everything. */
  projectId: string;
  tag: string;
  sortBy: ArtifactSortBy;
  includeArchived: boolean;
}

type RemoteState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; key: string; limit: number; rows: ArtifactRecord[] }
  | { status: 'error'; message: string };

export interface ArtifactResults {
  rows: ArtifactRecord[];
  /** The full answer is on its way; `rows` holds what is already here. */
  pending: boolean;
  error: string | null;
  retry: () => void;
  hasMore: boolean;
  showMore: () => void;
}

export const PAGE_ROWS = 200;

// What a type choice lists. All is the work itself: uploads are only found
// under Files, so pasted screenshots don't crowd out what agents made.
export function matchesType(item: ArtifactRecord, type: TypeFilter): boolean {
  return type === 'all' ? !isUpload(item) : listedKind(item) === type;
}

function matchesFilters(item: ArtifactRecord, filters: ArtifactFilters): boolean {
  if ((item.kind === 'change') !== filters.changesOnly) return false;
  if (!filters.includeArchived && item.archived) return false;
  if (!filters.changesOnly && !matchesType(item, filters.type)) return false;
  if (filters.projectId === NO_PROJECT && item.projectId) return false;
  if (filters.projectId && filters.projectId !== NO_PROJECT && item.projectId !== filters.projectId)
    return false;
  const tag = filters.tag.toLowerCase();
  return !tag || item.tags.some((own) => own.toLowerCase() === tag);
}

function compareArtifacts(a: ArtifactRecord, b: ArtifactRecord, sortBy: ArtifactSortBy): number {
  const pinDiff = Number(b.pinned) - Number(a.pinned);
  if (pinDiff !== 0) return pinDiff;
  if (sortBy === 'oldest') return a.createdAt - b.createdAt;
  if (sortBy === 'name') {
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  }
  if (sortBy === 'size') return b.sizeBytes - a.sizeBytes || b.updatedAt - a.updatedAt;
  return b.updatedAt - a.updatedAt;
}

function typeQuery(filters: ArtifactFilters): Parameters<typeof searchLibraryArtifacts>[0] {
  if (filters.changesOnly) return { kind: 'change' };
  if (filters.type === 'all') return { excludeKind: 'change', uploads: 'exclude' };
  return { kind: filters.type, uploads: 'as-files' };
}

/**
 * The files a view lists. The snapshot answers at once; the Library is asked
 * as well whenever a filter, a sort or "Show more" reaches past what it holds.
 */
export function useArtifactResults({
  artifacts,
  projectNames,
  filters,
  snapshotIsPartial,
  moreThanSnapshot,
}: {
  artifacts: readonly ArtifactRecord[];
  projectNames: ReadonlyMap<string, string>;
  /** Memoized by the caller: a new object asks again. */
  filters: ArtifactFilters;
  /** The snapshot holds none of what the unfiltered view should list. */
  snapshotIsPartial: boolean;
  /** The Library holds files the snapshot left out. */
  moreThanSnapshot: boolean;
}): ArtifactResults {
  const key = JSON.stringify(filters);
  const [extent, setExtent] = useState({ key, pages: 1 });
  const pages = extent.key === key ? extent.pages : 1;
  const limit = pages * PAGE_ROWS;
  const [remote, setRemote] = useState<RemoteState>({ status: 'idle' });
  const [retryNonce, setRetryNonce] = useState(0);
  const requestSeq = useRef(0);

  const needsRemote =
    filters.query !== '' ||
    filters.type !== 'all' ||
    filters.projectId !== '' ||
    filters.tag !== '' ||
    filters.sortBy !== 'recent' ||
    filters.includeArchived ||
    snapshotIsPartial ||
    pages > 1;
  // Rows answer the filters that asked for them; older rows wait out the next answer unused.
  const answer = needsRemote && remote.status === 'ready' && remote.key === key ? remote : null;

  useEffect(() => {
    const seq = ++requestSeq.current;
    if (!needsRemote) {
      setRemote({ status: 'idle' });
      return;
    }
    setRemote((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));
    const timer = window.setTimeout(
      () => {
        void searchLibraryArtifacts({
          ...(filters.query ? { query: filters.query } : {}),
          ...typeQuery(filters),
          ...(filters.projectId ? { projectId: filters.projectId } : {}),
          ...(filters.tag ? { tag: filters.tag } : {}),
          sortBy: filters.sortBy,
          limit,
          ...(filters.includeArchived ? { includeArchived: true } : {}),
        })
          .then((rows) => {
            if (requestSeq.current === seq) setRemote({ status: 'ready', key, limit, rows });
          })
          .catch((cause: unknown) => {
            if (requestSeq.current !== seq) return;
            setRemote({
              status: 'error',
              message: cause instanceof Error ? cause.message : 'Could not load artifacts.',
            });
          });
      },
      filters.query ? 150 : 0,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [artifacts, filters, key, limit, needsRemote, retryNonce]);

  const searchIndex = useMemo(
    () => new Map(artifacts.map((item) => [item.id, artifactSearchText(item, projectNames)])),
    [artifacts, projectNames],
  );

  const rows = useMemo(() => {
    const needle = filters.query.toLowerCase();
    const found = new Map<string, ArtifactRecord>();
    for (const item of answer?.rows ?? []) found.set(item.id, item);
    // The snapshot is newer than an answer after a pin, rename or archive here.
    for (const item of artifacts) {
      if (found.has(item.id) || !needle || searchIndex.get(item.id)?.includes(needle))
        found.set(item.id, item);
    }
    return [...found.values()]
      .filter((item) => matchesFilters(item, filters))
      .sort((a, b) => compareArtifacts(a, b, filters.sortBy));
  }, [answer, artifacts, filters, searchIndex]);

  return {
    rows,
    pending: needsRemote && remote.status !== 'error' && answer?.limit !== limit,
    error: needsRemote && remote.status === 'error' ? remote.message : null,
    retry: () => {
      setRetryNonce((nonce) => nonce + 1);
    },
    hasMore: needsRemote ? answer !== null && answer.rows.length >= answer.limit : moreThanSnapshot,
    showMore: () => {
      setExtent({ key, pages: Math.max(pages, Math.ceil(rows.length / PAGE_ROWS)) + 1 });
    },
  };
}
