import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { ArtifactKind } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { ARTIFACT_KIND_META, formatRelativeTime } from './libraryFormat';
import { fileCount, type ProjectFolder } from './projectFolders';
import './folderShelf.css';

const FOLDERS_SHOWN = 4;

function mainKind(kinds: ProjectFolder['kinds']): ArtifactKind {
  const ranked = (Object.entries(kinds) as [ArtifactKind, number][]).sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] ?? 'file';
}

function FolderPicture({ folder, coverUrl }: { folder: ProjectFolder; coverUrl: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const KindIcon = ARTIFACT_KIND_META[mainKind(folder.kinds)].icon;
  return (
    <span
      className="project-folder"
      style={{ '--folder': folder.color } as CSSProperties}
      aria-hidden="true"
    >
      <span className="project-folder-back" />
      <span className="project-folder-tab">
        <svg viewBox="0 0 24 12">
          <path d="M0 0h2c5 0 7 2 9.5 5.5C14 9.5 16.5 12 24 12H0z" />
        </svg>
      </span>
      <span className="project-folder-paper" />
      <span className="project-folder-paper" />
      <span className="project-folder-face">
        {coverUrl && coverUrl !== failedUrl ? (
          <img
            src={coverUrl}
            alt=""
            loading="lazy"
            onError={() => {
              setFailedUrl(coverUrl);
            }}
          />
        ) : (
          <KindIcon />
        )}
      </span>
    </span>
  );
}

/** One folder per project, the latest row of them until the rest are asked for. */
export function FolderShelf({
  folders,
  leftFolderId,
  objectUrl,
  onOpen,
}: {
  folders: readonly ProjectFolder[];
  /** The folder just backed out of: it is shown and focused when the folders mount. */
  leftFolderId: string | null;
  objectUrl: (id: string, options?: { version?: number }) => string | null;
  onOpen: (folder: ProjectFolder) => void;
}) {
  const [showAll, setShowAll] = useState(
    () => folders.findIndex((folder) => folder.id === leftFolderId) >= FOLDERS_SHOWN,
  );
  const leftRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // Backing out leaves focus on nothing. A search that brings the folders back does not.
    if (document.activeElement === document.body) leftRef.current?.focus();
  }, []);
  const shown = showAll ? folders : folders.slice(0, FOLDERS_SHOWN);
  return (
    <section aria-label="Projects">
      <div className="flex h-control-md items-center justify-between gap-3">
        <h2 className="text-subheading text-primary">Projects</h2>
        {folders.length > FOLDERS_SHOWN && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={showAll}
            onClick={() => {
              setShowAll((all) => !all);
            }}
          >
            {showAll ? 'Show fewer' : `Show all ${String(folders.length)}`}
          </Button>
        )}
      </div>
      <div className="mt-3 [container-type:inline-size]">
        <ul className="grid grid-cols-2 gap-x-5 gap-y-6 [@container(min-width:640px)]:grid-cols-4">
          {shown.map((folder) => (
            <li key={folder.id} className="min-w-0">
              <button
                ref={folder.id === leftFolderId ? leftRef : undefined}
                type="button"
                onClick={() => {
                  onOpen(folder);
                }}
                className="group block w-full cursor-pointer rounded-lg text-left"
              >
                <FolderPicture
                  folder={folder}
                  coverUrl={
                    folder.cover
                      ? objectUrl(folder.cover.artifactId, { version: folder.cover.version })
                      : null
                  }
                />
                <span className="mt-2.5 block truncate text-body-strong text-primary">
                  {folder.name}
                </span>
                <span className="block truncate text-caption text-muted">
                  {fileCount(folder.count)} · {formatRelativeTime(folder.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
