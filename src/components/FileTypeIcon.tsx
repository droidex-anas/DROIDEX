import {
  Archive,
  Braces,
  Code,
  File,
  FileText,
  Folder,
  FolderOpen,
  type IconComponent,
  Lock,
  Picture,
  SlidersHorizontal,
  Table,
  Terminal,
} from '@droidex/icons';
import type { AriaAttributes } from 'react';
import { resolveFilePresentation, type FilePresentationKind } from '../lib/filePresentation';

interface FileTypeIconProps extends Pick<AriaAttributes, 'aria-hidden' | 'aria-label'> {
  filename: string;
  isDirectory?: boolean;
  expanded?: boolean;
  className?: string;
}

// A file is drawn by the mark of its kind, all in the same quiet tone: at 14px
// a mark inside a small page cannot be read. The filename names the language.
const KIND_ICONS: Record<FilePresentationKind, IconComponent> = {
  react: Code,
  typescript: Code,
  javascript: Code,
  html: Code,
  css: Code,
  python: Code,
  rust: Code,
  json: Braces,
  package: Braces,
  shell: Terminal,
  markdown: FileText,
  pdf: FileText,
  document: FileText,
  docker: SlidersHorizontal,
  config: SlidersHorizontal,
  env: Lock,
  image: Picture,
  spreadsheet: Table,
  archive: Archive,
  unknown: File,
};

export function FileTypeIcon({
  filename,
  isDirectory = false,
  expanded = false,
  className,
  'aria-hidden': ariaHidden = true,
  'aria-label': ariaLabel,
}: FileTypeIconProps) {
  const presentation = resolveFilePresentation(filename);
  const Icon = isDirectory ? (expanded ? FolderOpen : Folder) : KIND_ICONS[presentation.kind];
  const sizeClasses = className ? '' : 'h-4 w-4';

  return (
    <Icon
      className={`${sizeClasses} shrink-0 text-muted ${className ?? ''}`.trim()}
      aria-hidden={ariaHidden}
      aria-label={ariaHidden ? undefined : (ariaLabel ?? filename)}
      role={ariaHidden ? undefined : 'img'}
    />
  );
}
