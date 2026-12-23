import type { ArtifactKind } from '@droidex/protocol';
import { DesignCanvasFilled, GitPullRequest } from '@droidex/icons';
import { FileTypeIcon } from '../../components/FileTypeIcon';
import { useCanvasCover } from '../canvas/canvasCovers';
import { cleanMarkdownExcerpt } from './libraryFormat';

/** What an attached Library file shows on its card: how a doc begins, a design's cover, else its icon. */
export function LibraryCardPreview({
  kind,
  fileName,
  excerpt,
  canvasId,
}: {
  kind: ArtifactKind;
  fileName: string;
  excerpt: string;
  canvasId: string | undefined;
}) {
  if (kind === 'doc') {
    const lines = cleanMarkdownExcerpt(excerpt, 4);
    if (lines.length > 0) {
      return (
        <span className="flex size-full flex-col justify-start gap-0.5 overflow-hidden p-2.5 text-left text-caption leading-tight text-secondary">
          {lines.map((line, i) => (
            <span key={i} className="truncate">
              {line}
            </span>
          ))}
        </span>
      );
    }
  }
  if (kind === 'design' && canvasId) return <DesignCover canvasId={canvasId} />;
  if (kind === 'design') return <DesignMark />;
  if (kind === 'change') {
    return <GitPullRequest className="size-icon-lg text-muted" aria-hidden="true" />;
  }
  return <FileTypeIcon filename={fileName} className="size-icon-lg" />;
}

function DesignCover({ canvasId }: { canvasId: string }) {
  const cover = useCanvasCover(canvasId);
  if (!cover) return <DesignMark />;
  return <img src={cover} alt="" draggable={false} className="size-full object-cover object-top" />;
}

function DesignMark() {
  return <DesignCanvasFilled className="size-icon-lg text-muted" aria-hidden="true" />;
}
