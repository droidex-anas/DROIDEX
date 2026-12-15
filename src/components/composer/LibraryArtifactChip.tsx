import {
  File,
  FileText,
  GitPullRequest,
  DesignCanvasFilled,
  Picture,
  Table,
  type IconComponent,
} from '@droidex/icons';
import type { ArtifactKind } from '@droidex/protocol';
import type { StagedLibraryArtifact } from '../../features/library/stagedLibraryArtifacts';
import { ChipRemoveButton } from './ChipRemoveButton';
import { Tooltip } from '../ui/Tooltip';

export const KIND_ICON: Record<ArtifactKind, IconComponent> = {
  doc: FileText,
  table: Table,
  image: Picture,
  design: DesignCanvasFilled,
  file: File,
  change: GitPullRequest,
};

/**
 * Blue navigable chip representing a Library artifact, such as one staged in
 * the composer. Clicking the chip opens the artifact; with `onRemove`,
 * hovering reveals the remove button without shifting layout.
 */
export function LibraryArtifactChip({
  item,
  onOpen,
  onRemove,
  openLabel = `Open ${item.artifact.title} in Library`,
}: {
  item: StagedLibraryArtifact;
  onOpen: () => void;
  onRemove?: () => void;
  openLabel?: string;
}) {
  const { artifact } = item;
  const KindIcon = KIND_ICON[artifact.kind];

  return (
    <span className="group relative inline-flex max-w-60 shrink-0 items-center rounded-lg bg-accent-soft transition-colors duration-150 ease-out hover:bg-accent/18">
      <Tooltip label={openLabel} className="min-w-0">
        <button
          type="button"
          onClick={onOpen}
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg py-1.5 pl-2.5 pr-3 text-left text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring"
        >
          <KindIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate text-label font-medium text-accent">{artifact.title}</span>
          {artifact.versionCount > 1 && (
            <span className="shrink-0 rounded-full bg-accent/15 px-1.5 py-0.25 text-caption tabular-nums text-accent">
              v{artifact.currentVersion}
            </span>
          )}
        </button>
      </Tooltip>
      {onRemove && <ChipRemoveButton title={`Remove ${artifact.title}`} onRemove={onRemove} />}
    </span>
  );
}
