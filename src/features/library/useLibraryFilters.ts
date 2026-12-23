import { useMemo, useState } from 'react';
import type {
  ArtifactKind,
  ArtifactRecord,
  ArtifactSortBy,
  ArtifactTagCount,
} from '@droidex/protocol';
import type { LibraryFilter } from './LibraryFilterMenu';
import { ARTIFACT_KIND_META } from './libraryFormat';
import { NO_PROJECT, type ProjectFolder } from './projectFolders';
import type { ArtifactFilters, TypeFilter } from './useArtifactResults';

export const TYPE_ORDER: Exclude<ArtifactKind, 'change'>[] = [
  'doc',
  'table',
  'image',
  'design',
  'file',
];

// How a file was captured, which the sidecar tags it with. They sort nothing for the user.
const CAPTURE_TAGS = new Set(['output', 'chat', 'project', 'attachment', 'image', 'workspace']);

function countTags(artifacts: readonly ArtifactRecord[]): ArtifactTagCount[] {
  const counts = new Map<string, number>();
  for (const item of artifacts) {
    if (item.archived) continue;
    for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return Array.from(counts, ([tag, count]) => ({ tag, count })).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag),
  );
}

interface LibraryFilterSources {
  changesOnly: boolean;
  folder: ProjectFolder | null;
  artifacts: readonly ArtifactRecord[];
  artifactTags?: readonly ArtifactTagCount[];
  projectNames: ReadonlyMap<string, string>;
  totalArchivedCount: number;
}

/** What the Library list is narrowed to, and the choices its Filter menu offers. */
export function useLibraryFilters({
  changesOnly,
  folder,
  artifacts,
  artifactTags,
  projectNames,
  totalArchivedCount,
}: LibraryFilterSources) {
  const [search, setSearch] = useState('');
  const [type, setType] = useState<TypeFilter>('all');
  const [project, setProject] = useState('');
  const [tag, setTag] = useState('');
  const [sortBy, setSortBy] = useState<ArtifactSortBy>('recent');
  const [includeArchived, setIncludeArchived] = useState(false);

  const query = search.trim();
  const projectId = folder?.id ?? project;
  const filters = useMemo<ArtifactFilters>(
    () => ({ changesOnly, query, type, projectId, tag, sortBy, includeArchived }),
    [changesOnly, query, type, projectId, tag, sortBy, includeArchived],
  );
  const tags = useMemo(
    () =>
      (artifactTags ?? countTags(artifacts)).filter(
        (entry) => !CAPTURE_TAGS.has(entry.tag.toLowerCase()),
      ),
    [artifactTags, artifacts],
  );

  const archive: LibraryFilter = {
    label: 'Archive',
    options:
      totalArchivedCount > 0
        ? [
            {
              value: 'archived',
              label: 'Include archived',
              // The count covers the whole Library, so a project page leaves it out.
              count: folder ? undefined : totalArchivedCount,
            },
          ]
        : [],
    value: includeArchived ? 'archived' : '',
    onChange: (next) => {
      setIncludeArchived(next !== '');
    },
  };
  const byProject: LibraryFilter = {
    label: 'Project',
    options: [
      ...Array.from(projectNames, ([value, label]) => ({ value, label })),
      { value: NO_PROJECT, label: 'Not in a project' },
    ],
    value: project,
    onChange: setProject,
  };
  const byType: LibraryFilter = {
    label: 'Type',
    options: TYPE_ORDER.map((kind) => ({ value: kind, label: ARTIFACT_KIND_META[kind].plural })),
    value: type === 'all' ? '' : type,
    onChange: (next) => {
      setType(next === '' ? 'all' : (next as TypeFilter));
    },
  };
  const byTag: LibraryFilter = {
    label: 'Tag',
    options: tags.map((entry) => ({
      value: entry.tag,
      label: entry.tag,
      count: folder ? undefined : entry.count,
    })),
    value: tag,
    onChange: setTag,
  };

  let menu = [byType, byTag, archive];
  // A project page shows its types beside the search instead.
  if (folder) menu = [byTag, archive];
  if (changesOnly) menu = [byProject, archive];

  return {
    search,
    setSearch,
    type,
    setType,
    sortBy,
    setSortBy,
    filters,
    menu,
    filtering: query !== '' || type !== 'all' || project !== '' || tag !== '',
    clear: () => {
      setSearch('');
      setType('all');
      setProject('');
      setTag('');
    },
    showArchived: () => {
      setIncludeArchived(true);
    },
  };
}
