import { useState, type RefObject } from 'react';
import { ChevronRight, RefreshCw } from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/Page';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import { runLibraryBackfill } from './libraryClient';
import { formatRelativeTime } from './libraryFormat';
import { NewArtifactMenu } from './NewArtifactMenu';
import { NO_PROJECT, fileCount, type ProjectFolder } from './projectFolders';

function SyncButton({ onSynced }: { onSynced: () => Promise<void> }) {
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    setSyncing(true);
    try {
      const { artifactsAdded, memoriesAdded } = await runLibraryBackfill();
      await onSynced();
      if (artifactsAdded + memoriesAdded > 0) {
        toast.success(
          `Synced ${String(artifactsAdded)} artifacts and ${String(memoriesAdded)} memories`,
        );
      } else {
        toast.info('Library is up to date with your workspace.');
      }
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not sync workspace.');
    } finally {
      setSyncing(false);
    }
  };
  return (
    <Tooltip label="Sync saved Canvas frames and files from the past 30 days" placement="bottom">
      <Button
        variant="ghost"
        icon={RefreshCw}
        loading={syncing}
        onClick={() => {
          void sync();
        }}
      >
        Sync
      </Button>
    </Tooltip>
  );
}

/** Heads the Library's files: all of them, or one project's with the way back. */
export function ArtifactsHeader({
  folder,
  backRef,
  onBack,
  onOpenProject,
  onRefresh,
  onCreated,
}: {
  /** The project whose page this is, or null for the whole Library. */
  folder: ProjectFolder | null;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack: () => void;
  /** Opens the project itself, when it still exists. */
  onOpenProject?: () => void;
  onRefresh: () => Promise<void>;
  onCreated: (artifact: ArtifactRecord) => void;
}) {
  const newMenu = (
    <NewArtifactMenu
      project={
        folder && folder.id !== NO_PROJECT ? { id: folder.id, name: folder.name } : undefined
      }
      onCreated={async (created) => {
        await onRefresh();
        onCreated(created);
      }}
    />
  );
  if (!folder) {
    return (
      <PageHeader
        title="Library"
        description="Work you and your agents have saved across projects."
        className="pb-4"
        actions={
          <>
            <SyncButton onSynced={onRefresh} />
            {newMenu}
          </>
        }
      />
    );
  }
  return (
    <PageHeader
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <button
            ref={backRef}
            type="button"
            onClick={onBack}
            className="shrink-0 cursor-pointer rounded-sm text-muted transition-colors duration-quick hover:text-primary"
          >
            Library
          </button>
          <ChevronRight className="size-icon-md shrink-0 text-quiet" aria-hidden="true" />
          <span className="truncate" title={folder.name}>
            {folder.name}
          </span>
        </span>
      }
      description={`${fileCount(folder.count)} · Updated ${formatRelativeTime(folder.updatedAt).replace('Just', 'just')}`}
      className="pb-4"
      actions={
        <>
          {onOpenProject && (
            <Button variant="secondary" onClick={onOpenProject}>
              Open project
            </Button>
          )}
          {newMenu}
        </>
      }
    />
  );
}
