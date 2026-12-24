import { Books, Search } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { ArtifactGallery, type ArtifactGalleryProps } from './ArtifactGallery';
import { ArtifactRowsSkeleton } from './ArtifactRowsSkeleton';
import { PAGE_ROWS, type ArtifactResults } from './useArtifactResults';

interface ArtifactResultsListProps extends Omit<ArtifactGalleryProps, 'artifacts'> {
  results: ArtifactResults;
  /** What the list calls its rows: files or changes. */
  noun: string;
  query: string;
  /** Whether a search or a filter narrows the list. */
  filtering: boolean;
  /** The project the list is limited to, on that project's page. */
  folderName?: string;
  anyArchived: boolean;
  onClearFilters: () => void;
  onShowArchived: () => void;
}

/** The files found, or why there are none to show. */
export function ArtifactResultsList({
  results,
  noun,
  query,
  filtering,
  folderName,
  anyArchived,
  onClearFilters,
  onShowArchived,
  ...gallery
}: ArtifactResultsListProps) {
  const { rows, pending, error } = results;
  if (rows.length > 0) {
    return (
      <>
        <ArtifactGallery {...gallery} artifacts={rows} />
        {(results.hasMore || (pending && rows.length >= PAGE_ROWS)) && (
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" busy={pending} onClick={results.showMore}>
              Show more
            </Button>
          </div>
        )}
      </>
    );
  }
  if (error) {
    return (
      <EmptyState icon={Books} title={`Could not load ${noun}`} description={error}>
        <Button variant="secondary" onClick={results.retry}>
          Retry
        </Button>
      </EmptyState>
    );
  }
  if (pending) {
    return (
      <div className="-mx-2">
        <ArtifactRowsSkeleton label={`Loading ${noun}`} rowClassName="h-12 px-2" />
      </div>
    );
  }
  if (filtering) {
    return (
      <EmptyState
        icon={Search}
        title={query ? `Nothing matches “${query}”` : `No matching ${noun}`}
        description={
          folderName ? `This list covers ${folderName} only.` : 'Try other words or fewer filters.'
        }
      >
        <Button variant="secondary" onClick={onClearFilters}>
          Clear filters
        </Button>
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={Books}
      title={`No active ${noun}`}
      description={anyArchived ? 'Everything here is archived.' : 'New files will appear here.'}
    >
      {anyArchived && (
        <Button variant="secondary" onClick={onShowArchived}>
          Show archived
        </Button>
      )}
    </EmptyState>
  );
}
