import {
  Archive,
  Braces,
  File,
  FileText,
  type IconComponent,
  Music,
  Picture,
  Table,
  Video,
} from '@droidex/icons';
import type { FileKind } from '../../lib/fileKind';

// A few family glyphs rather than FileTypeIcon: its language marks would load
// with the composer and push the first bundle over budget.
export const FILE_KIND_ICON: Record<FileKind, IconComponent> = {
  pdf: FileText,
  document: FileText,
  text: FileText,
  presentation: FileText,
  spreadsheet: Table,
  image: Picture,
  video: Video,
  audio: Music,
  code: Braces,
  data: Braces,
  archive: Archive,
  file: File,
};
