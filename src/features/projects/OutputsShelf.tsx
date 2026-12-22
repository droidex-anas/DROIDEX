import { useEffect, useState } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { useStoreDispatch } from '../../hooks/useStore';
import { formatRelativeTime } from '../../lib/time';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { buildLibraryObjectUrl, loadBridgeHttpInfo } from '../library/libraryClient';
import { ARTIFACT_KIND_META } from '../library/libraryFormat';

const SHELF_SIZE = 6;

/* What the Project saved to the Library, at the bottom of its home: pictures
   as pictures, then everything else as rows, each opening in the panel. Pull
   requests are on their tasks. Nothing saved, no shelf. */
export function OutputsShelf({
  artifacts,
  onOpenArtifact,
}: {
  artifacts: readonly ArtifactRecord[];
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const shown = artifacts.slice(0, SHELF_SIZE);
  const images = shown.filter((artifact) => artifact.kind === 'image');
  const files = shown.filter((artifact) => artifact.kind !== 'image');
  const imageUrl = useImageUrls(images.length > 0);
  if (shown.length === 0) return null;
  return (
    <section aria-label="Outputs" className="flex flex-col">
      <SectionHeader
        inset
        title="Outputs"
        action={shown.length < artifacts.length ? <ViewAll /> : undefined}
      />
      {images.length > 0 && (
        <ul className="grid grid-cols-2 gap-2 px-3 py-1">
          {images.map((artifact) => (
            <li key={artifact.id} className="min-w-0">
              <ImageTile
                artifact={artifact}
                url={imageUrl(artifact.id)}
                onOpen={() => {
                  onOpenArtifact(artifact);
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <ul className="flex flex-col">
        {files.map((artifact) => {
          const KindIcon = ARTIFACT_KIND_META[artifact.kind].icon;
          return (
            <li key={artifact.id}>
              <Row
                icon={<KindIcon aria-hidden="true" className="size-icon-sm" />}
                label={artifact.title}
                meta={formatRelativeTime(artifact.updatedAt)}
                aria-label={`Open ${artifact.title}`}
                onClick={() => {
                  onOpenArtifact(artifact);
                }}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A picture with its name under it; its space is kept while it loads, or when it cannot. */
function ImageTile({
  artifact,
  url,
  onOpen,
}: {
  artifact: ArtifactRecord;
  url: string | null;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Open ${artifact.title}`}
      onClick={onOpen}
      className="group flex w-full flex-col gap-1.5 rounded-md pb-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      <span className="block aspect-video w-full overflow-hidden rounded-md bg-elevated">
        {url && !failed && (
          <img
            src={url}
            alt=""
            onError={() => {
              setFailed(true);
            }}
            className="size-full object-cover object-top transition-opacity duration-150 ease-out group-hover:opacity-80"
          />
        )}
      </span>
      <span className="truncate text-label text-secondary">{artifact.title}</span>
    </button>
  );
}

function ViewAll() {
  const dispatch = useStoreDispatch();
  return (
    <button
      type="button"
      onClick={() => {
        dispatch({ type: 'OPEN_LIBRARY', tab: 'artifacts' });
      }}
      className="-my-1.5 inline-flex h-control-sm items-center rounded-sm text-label text-muted transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      View all
    </button>
  );
}

/** Where the Library serves each image, once the bridge says where it listens. */
function useImageUrls(hasImage: boolean) {
  const [http, setHttp] = useState<Awaited<ReturnType<typeof loadBridgeHttpInfo>> | null>(null);
  useEffect(() => {
    if (!hasImage) return;
    let current = true;
    loadBridgeHttpInfo().then(
      (info) => {
        if (current) setHttp(info);
      },
      // Without the bridge's address the tile stays empty over its name.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [hasImage]);
  return (id: string) => (http ? buildLibraryObjectUrl(http, id) : null);
}
