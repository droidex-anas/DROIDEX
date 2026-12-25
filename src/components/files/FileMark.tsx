import type { SVGProps } from 'react';
import { File, FileText, Music, Picture, Video, type IconComponent } from '@droidex/icons';
import { fileKindInfo, fileMarkLabel, type FileKind } from '../../lib/fileKind';
import { cn } from '../ui/cn';

const TONE: Partial<Record<FileKind, string>> = {
  pdf: 'text-danger',
  spreadsheet: 'text-success',
  document: 'text-link',
  presentation: 'text-warning',
};

// These say what they are without letters.
const GLYPH: Partial<Record<FileKind, IconComponent>> = {
  video: Video,
  audio: Music,
};

// What a name without a short format leaves.
const UNNAMED: Partial<Record<FileKind, IconComponent>> = {
  image: Picture,
  file: File,
};

/**
 * A file's own mark: the top of a sheet over the letters of its format, in the
 * colour of its kind. It stands wherever a file has no picture of itself.
 */
export function FileMark({
  name,
  large = false,
  className,
  ...rest
}: {
  name: string;
  /** The size it has where a file's picture would be. */
  large?: boolean;
} & Omit<SVGProps<SVGSVGElement>, 'name' | 'ref' | 'children'>) {
  const { kind } = fileKindInfo(name);
  const label = fileMarkLabel(name);
  const classes = cn('shrink-0', TONE[kind] ?? 'text-muted', large && 'size-control-md', className);
  const Glyph = GLYPH[kind] ?? (label ? null : (UNNAMED[kind] ?? FileText));
  if (Glyph) return <Glyph className={classes} {...rest} />;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn('font-sans', classes)}
      {...rest}
    >
      <path d="M5 11V7.25C5 4.65 6.15 3.5 8.75 3.5h5.1c.75 0 1.35.25 1.9.8l2.45 2.45c.55.55.8 1.15.8 1.9V11" />
      <text
        x="12"
        y="21.25"
        textAnchor="middle"
        fontSize="8.75"
        fontWeight="800"
        fill="currentColor"
        stroke="none"
        // Four letters are drawn in to the sheet's own width.
        {...(label.length > 3 ? { textLength: 22, lengthAdjust: 'spacingAndGlyphs' } : {})}
      >
        {label}
      </text>
    </svg>
  );
}
