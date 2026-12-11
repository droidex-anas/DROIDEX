import {
  Archive,
  Css,
  Docker,
  Dotenv,
  File,
  FileText,
  Folder,
  FolderOpen,
  Html,
  type IconComponent,
  JavaScript,
  Json,
  Markdown,
  Npm,
  Picture,
  Python,
  ReactMark,
  Rust,
  Shell,
  SlidersHorizontal,
  Table,
  TypeScript,
} from '@droidex/icons';
import type { AriaAttributes } from 'react';
import { resolveFilePresentation, type FilePresentationKind } from '../lib/filePresentation';

interface FileTypeIconProps extends Pick<AriaAttributes, 'aria-hidden' | 'aria-label'> {
  filename: string;
  isDirectory?: boolean;
  expanded?: boolean;
  className?: string;
}

// A file wears the mark of its language in one quiet tone; a kind with no mark
// of its own uses a DROIDEX glyph.
const KINDS: Record<FilePresentationKind, [IconComponent, string]> = {
  react: [ReactMark, 'text-accent'],
  typescript: [TypeScript, 'text-accent'],
  javascript: [JavaScript, 'text-warning'],
  json: [Json, 'text-warning'],
  css: [Css, 'text-accent'],
  html: [Html, 'text-warning'],
  markdown: [Markdown, 'text-secondary'],
  python: [Python, 'text-accent'],
  rust: [Rust, 'text-warning'],
  shell: [Shell, 'text-success'],
  docker: [Docker, 'text-accent'],
  package: [Npm, 'text-danger'],
  env: [Dotenv, 'text-warning'],
  config: [SlidersHorizontal, 'text-muted'],
  image: [Picture, 'text-accent'],
  pdf: [FileText, 'text-danger'],
  document: [FileText, 'text-accent'],
  spreadsheet: [Table, 'text-success'],
  archive: [Archive, 'text-warning'],
  unknown: [File, 'text-muted'],
};

export function FileTypeIcon({
  filename,
  isDirectory = false,
  expanded = false,
  className,
  'aria-hidden': ariaHidden = true,
  'aria-label': ariaLabel,
}: FileTypeIconProps) {
  const [KindIcon, tone] = KINDS[resolveFilePresentation(filename).kind];
  const Icon = isDirectory ? (expanded ? FolderOpen : Folder) : KindIcon;
  const sizeClasses = className ? '' : 'h-4 w-4';

  return (
    <Icon
      className={`${sizeClasses} shrink-0 ${isDirectory ? 'text-muted' : tone} ${className ?? ''}`.trim()}
      aria-hidden={ariaHidden}
      aria-label={ariaHidden ? undefined : (ariaLabel ?? filename)}
      role={ariaHidden ? undefined : 'img'}
    />
  );
}
