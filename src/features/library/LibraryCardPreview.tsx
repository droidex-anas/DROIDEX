import type { ArtifactKind } from '@droidex/protocol';
import { DesignCanvasFilled, GitPullRequest } from '@droidex/icons';
import { useCanvasCover } from '../canvas/canvasCovers';
import { LibraryFileThumb } from './LibraryFileThumb';

/** What an attached Library file shows on its card: its file's picture, or its kind's mark. */
export function LibraryCardPreview({
  id,
  version,
  kind,
  fileName,
  excerpt,
}: {
  id: string;
  version: number | undefined;
  kind: ArtifactKind;
  fileName: string;
  excerpt: string;
}) {
  // The one picture a canvas keeps may be of another of its designs.
  if (kind === 'design') return <DesignMark />;
  if (kind === 'change') {
    return <GitPullRequest className="size-icon-lg text-muted" aria-hidden="true" />;
  }
  return (
    <LibraryFileThumb id={id} version={version} fileName={fileName} excerpt={excerpt} compact />
  );
}

export function DesignCover({ canvasId }: { canvasId: string }) {
  const cover = useCanvasCover(canvasId);
  if (!cover) return <DesignMark />;
  return <img src={cover} alt="" draggable={false} className="size-full object-cover object-top" />;
}

function DesignMark() {
  return <DesignCanvasFilled className="size-icon-lg text-muted" aria-hidden="true" />;
}
