import { useEffect, useState } from 'react';
import { FolderOpen, Music } from '@droidex/icons';
import { Button } from '../ui/Button';
import { PreviewProblem } from './PreviewStatus';

/** A recording played in place, with the platform's own controls. */
export function MediaPreview({
  kind,
  bytes,
  fileName,
  onReveal,
}: {
  kind: 'video' | 'audio';
  bytes: Uint8Array;
  fileName: string;
  onReveal?: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Untyped on purpose: Chromium then reads the format from the file, and
    // plays a .mov it would refuse by its declared type.
    const blobUrl = URL.createObjectURL(new Blob([bytes as unknown as BlobPart]));
    setUrl(blobUrl);
    setFailed(false);
    return () => {
      URL.revokeObjectURL(blobUrl);
    };
  }, [bytes]);

  if (failed) {
    return (
      <PreviewProblem
        title={`This ${kind} can't be played here`}
        detail="Its format isn't one DROIDEX can play."
      >
        {onReveal && (
          <Button variant="ghost" icon={FolderOpen} className="mt-2" onClick={onReveal}>
            Show in folder
          </Button>
        )}
      </PreviewProblem>
    );
  }
  if (url === null) return null;
  const player = {
    src: url,
    controls: true,
    'aria-label': fileName,
    onError: () => {
      setFailed(true);
    },
  };
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 p-4">
      {kind === 'video' ? (
        <video {...player} playsInline className="max-h-full max-w-full rounded-md" />
      ) : (
        <>
          <Music className="size-7 text-muted" />
          <audio {...player} className="w-full max-w-dialog-confirm" />
        </>
      )}
    </div>
  );
}
