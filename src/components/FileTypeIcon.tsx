import {
  Css,
  Docker,
  Dotenv,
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
  TypeScript,
} from '@droidex/icons';
import type { AriaAttributes } from 'react';
import { FileMark } from './files/FileMark';
import { resolveFilePresentation, type FilePresentationKind } from '../lib/filePresentation';

interface FileTypeIconProps extends Pick<AriaAttributes, 'aria-hidden' | 'aria-label'> {
  filename: string;
  isDirectory?: boolean;
  expanded?: boolean;
  className?: string;
}

// A file wears the mark of its language in one quiet tone; any other wears the
// DROIDEX mark of its format.
const LANGUAGES: Partial<Record<FilePresentationKind, [IconComponent, string]>> = {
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
};

export function FileTypeIcon({
  filename,
  isDirectory = false,
  expanded = false,
  className,
  'aria-hidden': ariaHidden = true,
  'aria-label': ariaLabel,
}: FileTypeIconProps) {
  const [Icon, tone] = isDirectory
    ? [expanded ? FolderOpen : Folder, 'text-muted']
    : (LANGUAGES[resolveFilePresentation(filename).kind] ?? [null, '']);
  const classes = `${className ?? 'size-icon-md'} shrink-0 ${tone}`;
  const label = {
    'aria-hidden': ariaHidden,
    'aria-label': ariaHidden ? undefined : (ariaLabel ?? filename),
    role: ariaHidden ? undefined : 'img',
  };
  if (!Icon) return <FileMark name={filename} className={classes} {...label} />;

  return <Icon className={classes} {...label} />;
}
