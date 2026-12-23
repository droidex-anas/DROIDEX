import { useMemo, useState, type ReactNode, type RefObject } from 'react';
import { Books, LayoutGrid, LayoutList } from '@droidex/icons';
import type { ArtifactRecord, ArtifactTagCount, ProjectView } from '@droidex/protocol';
import { EmptyState } from '../../components/ui/EmptyState';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import {
  loadLibraryView,
  saveLibraryView,
  type LibraryView,
} from '../../hooks/persistedUiPreferences';
import type { ArtifactActions } from './ArtifactGallery';
import { ArtifactResultsList } from './ArtifactResultsList';
import { LibraryFilterMenu } from './LibraryFilterMenu';
import { SearchField, SortTitle } from './LibraryListControls';
import { FolderShelf } from './FolderShelf';
import { ARTIFACT_KIND_META } from './libraryFormat';
import { NO_PROJECT, type ProjectFolder } from './projectFolders';
import { matchesType, useArtifactResults, type TypeFilter } from './useArtifactResults';
import { TYPE_ORDER, useLibraryFilters } from './useLibraryFilters';

interface ArtifactsSectionProps extends ArtifactActions {
  changesOnly: boolean;
  /** The Library's section switch, which leads the toolbar outside a project. */
  sections: ReactNode;
  scrollRef: RefObject<HTMLDivElement | null>;
  artifacts: readonly ArtifactRecord[];
  artifactTags?: readonly ArtifactTagCount[];
  totalCount: number;
  totalActiveCount: number;
  totalArchivedCount: number;
  projects: readonly ProjectView[];
  folders: readonly ProjectFolder[];
  /** The project whose page this is, or null for the whole Library. */
  folder: ProjectFolder | null;
  /** The folder just backed out of, which takes focus again. */
  leftFolderId: string | null;
  onOpenFolder: (folder: ProjectFolder) => void;
}

export function ArtifactsSection({
  changesOnly,
  sections,
  scrollRef,
  artifacts,
  artifactTags,
  totalCount,
  totalActiveCount,
  totalArchivedCount,
  projects,
  folders,
  folder,
  leftFolderId,
  onOpenFolder,
  ...actions
}: ArtifactsSectionProps) {
  const [view, setView] = useState<LibraryView>(loadLibraryView);

  const projectNames = useMemo(() => {
    const names = new Map(projects.map((item) => [item.id, item.name]));
    for (const item of artifacts) {
      if (item.projectId && item.projectTitle && !names.has(item.projectId)) {
        names.set(item.projectId, item.projectTitle);
      }
    }
    return names;
  }, [projects, artifacts]);

  const narrowed = useLibraryFilters({
    changesOnly,
    folder,
    artifacts,
    artifactTags,
    projectNames,
    totalArchivedCount,
  });
  const { filters, filtering } = narrowed;
  const { query, sortBy } = filters;

  const { active, listed } = useMemo(() => {
    const current = artifacts.filter((item) => !item.archived);
    return {
      active: current.length,
      // Uploads are only listed under Files, so they leave the unfiltered view empty.
      listed: current.filter((item) => changesOnly || matchesType(item, 'all')).length,
    };
  }, [artifacts, changesOnly]);

  const results = useArtifactResults({
    artifacts,
    projectNames,
    filters,
    snapshotIsPartial:
      (!filters.includeArchived && listed === 0 && totalActiveCount > 0) ||
      (artifacts.length === 0 && totalCount > 0),
    moreThanSnapshot: totalActiveCount > active,
  });
  const { rows } = results;

  // Folders say nothing until some file belongs to a project.
  const matchingFolders = useMemo(
    () =>
      folders.some((item) => item.id !== NO_PROJECT)
        ? folders.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()))
        : [],
    [folders, query],
  );
  const types = folder ? TYPE_ORDER.filter((kind) => folder.kinds[kind]) : [];
  const noun = changesOnly ? 'changes' : 'files';

  if (artifacts.length === 0 && totalCount === 0) {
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

  let title: string | undefined;
  if (changesOnly) title = 'Changes';
  if (query) title = 'Results';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {folder ? (
          <SegmentedControl<TypeFilter>
            label="Type"
            size="md"
            value={narrowed.type}
            onChange={narrowed.setType}
            options={[
              { value: 'all', label: 'All' },
              ...types.map((kind) => ({ value: kind, label: ARTIFACT_KIND_META[kind].plural })),
            ]}
          />
        ) : (
          sections
        )}
        <SearchField
          label={changesOnly ? 'Search changes' : 'Search artifacts'}
          placeholder={folder ? 'Search this project…' : `Search ${noun}…`}
          value={narrowed.search}
          onChange={narrowed.setSearch}
        />
      </div>

      {!changesOnly && !folder && matchingFolders.length > 0 && (
        <FolderShelf
          folders={matchingFolders}
          leftFolderId={leftFolderId}
          objectUrl={actions.objectUrl}
          onOpen={onOpenFolder}
        />
      )}

      <section aria-label={title ?? 'Files'}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-0 items-center gap-2">
            <SortTitle title={title} sortBy={sortBy} onChange={narrowed.setSortBy} />
            <span role="status" className="text-body tabular-nums text-muted">
              {filtering && !results.pending
                ? `${rows.length.toLocaleString()}${results.hasMore ? '+' : ''}`
                : ''}
            </span>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <LibraryFilterMenu filters={narrowed.menu} />
            <SegmentedControl<LibraryView>
              label="Layout"
              size="md"
              value={view}
              onChange={(next) => {
                setView(next);
                saveLibraryView(next);
              }}
              options={[
                { value: 'list', label: 'List', icon: LayoutList },
                { value: 'grid', label: 'Grid', icon: LayoutGrid },
              ]}
            />
          </div>
        </div>
        <ArtifactResultsList
          {...actions}
          results={results}
          noun={noun}
          query={query}
          filtering={filtering}
          folderName={folder?.name}
          anyArchived={totalArchivedCount > 0}
          onClearFilters={narrowed.clear}
          onShowArchived={narrowed.showArchived}
          view={view}
          capDays={!filtering && !folder && sortBy === 'recent'}
          groupByDay={view === 'grid' && (sortBy === 'recent' || sortBy === 'oldest')}
          place={folder ? 'chat' : 'project'}
          projectNames={projectNames}
          label={changesOnly ? 'Changes' : 'Artifacts'}
          scrollRef={scrollRef}
        />
      </section>
    </div>
  );
}
