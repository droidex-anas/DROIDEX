import { lazy, Suspense, useState } from 'react';
import { Play } from '@droidex/icons';
import { fileKindInfo, isDelimited } from '../../lib/fileKind';
import { FileMark } from './FileMark';

const FileExcerpt = lazy(() => import('./FileExcerpt').then((m) => ({ default: m.FileExcerpt })));

const TEXT_KINDS = new Set(['text', 'data', 'code']);

/**
 * Whether a file's picture is drawn from its first lines rather than by the OS.
 * A web page's markup is not what it looks like, so it keeps its mark.
 */
export function showsExcerpt(name: string): boolean {
  if (/\.html?$/i.test(name)) return false;
  return isDelimited(name) || TEXT_KINDS.has(fileKindInfo(name).kind);
}

/**
 * The picture on a file's card: its first page, a video's poster, its first
 * rows or lines, or its mark when there is nothing to draw. It fills the
 * positioned box it is given.
 */
export function FileThumb({
  name,
  src = null,
  excerpt = '',
}: {
  name: string;
  /** A drawn picture of the file. */
  src?: string | null;
  /** How the file begins, for one that is text. */
  excerpt?: string;
}) {
  // Keyed by src, so a card handed another file waits for that one's picture.
  const [drawnSrc, setDrawnSrc] = useState<string | null>(null);
  if (excerpt.trim() && showsExcerpt(name))
    return (
      <Suspense fallback={null}>
        <FileExcerpt name={name} text={excerpt} />
      </Suspense>
    );
  const drawn = src !== null && drawnSrc === src;
  const { kind } = fileKindInfo(name);
  return (
    <>
      {!drawn && <FileMark name={name} large />}
      {src !== null && (
        <img
          src={src}
          alt=""
          draggable={false}
          loading="lazy"
          className={`absolute inset-0 size-full object-cover ${
            kind === 'image' || kind === 'video' ? '' : 'object-top'
          } ${drawn ? '' : 'opacity-0'}`}
          onLoad={() => {
            setDrawnSrc(src);
          }}
          onError={() => {
            setDrawnSrc(null);
          }}
        />
      )}
      {drawn && kind === 'video' && (
        <span className="relative flex size-control-sm items-center justify-center rounded-full bg-bg/70 text-primary">
          <Play className="size-icon-sm fill-current" />
        </span>
      )}
    </>
  );
}
