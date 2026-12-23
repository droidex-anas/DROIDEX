import { useState } from 'react';
import { DesignCanvasFilled, GitPullRequest } from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { FileTypeIcon } from '../../components/FileTypeIcon';
import { cn } from '../../components/ui/cn';
import { artifactFilename } from './artifactFilename';

function KindGlyph({ artifact }: { artifact: ArtifactRecord }) {
  if (artifact.kind === 'design') return <DesignCanvasFilled className="size-icon-md" />;
  if (artifact.kind === 'change') return <GitPullRequest className="size-icon-md" />;
  return <FileTypeIcon filename={artifactFilename(artifact)} className="size-icon-md" />;
}

/** The small picture that leads a row: the image itself, or the mark of its file type. */
export function ArtifactThumb({
  artifact,
  objectUrl,
  className,
}: {
  artifact: ArtifactRecord;
  objectUrl: string | null;
  /** The tile's tone, one step off the surface it sits on. */
  className: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (artifact.kind === 'image' && objectUrl && objectUrl !== failedUrl) {
    return (
      <img
        src={objectUrl}
        alt=""
        loading="lazy"
        onError={() => {
          setFailedUrl(objectUrl);
        }}
        className={cn('size-8 shrink-0 rounded-sm object-cover', className)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-sm text-secondary',
        className,
      )}
    >
      <KindGlyph artifact={artifact} />
    </span>
  );
}
