// What kind of file a name says it is: the words for it ("Text document",
// "PDF", "Video") and the letters on its mark. Pure mapping from the file name (extension first, MIME as fallback) so the
// same logic serves pasted blobs, picker paths, and queued-prompt restores.

import { formatFileSize } from './fileSize';
import { pathFileName } from './pathDisplay';

export type FileKind =
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'text'
  | 'data'
  | 'code'
  | 'image'
  | 'video'
  | 'audio'
  | 'archive'
  | 'file';

export interface FileKindInfo {
  kind: FileKind;
  label: string;
}

const KIND_BY_EXTENSION: Record<string, FileKind> = {
  pdf: 'pdf',
  doc: 'document',
  docx: 'document',
  odt: 'document',
  rtf: 'document',
  pages: 'document',
  txt: 'text',
  md: 'text',
  markdown: 'text',
  log: 'text',
  xls: 'spreadsheet',
  xlsx: 'spreadsheet',
  ods: 'spreadsheet',
  numbers: 'spreadsheet',
  csv: 'spreadsheet',
  tsv: 'spreadsheet',
  ppt: 'presentation',
  pptx: 'presentation',
  odp: 'presentation',
  key: 'presentation',
  xml: 'data',
  json: 'data',
  yaml: 'data',
  yml: 'data',
  toml: 'data',
  html: 'data',
  htm: 'data',
  js: 'code',
  jsx: 'code',
  ts: 'code',
  tsx: 'code',
  py: 'code',
  rb: 'code',
  go: 'code',
  rs: 'code',
  java: 'code',
  kt: 'code',
  c: 'code',
  h: 'code',
  cpp: 'code',
  cs: 'code',
  swift: 'code',
  sh: 'code',
  sql: 'code',
  css: 'code',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  avif: 'image',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  m4v: 'video',
  ogv: 'video',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  aac: 'audio',
  ogg: 'audio',
  oga: 'audio',
  opus: 'audio',
  flac: 'audio',
  zip: 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  rar: 'archive',
  '7z': 'archive',
};

const KIND_LABELS: Record<FileKind, string> = {
  pdf: 'PDF',
  document: 'Text document',
  spreadsheet: 'Spreadsheet',
  presentation: 'Presentation',
  text: 'Text file',
  data: 'Data file',
  code: 'Code file',
  image: 'Image',
  video: 'Video',
  audio: 'Audio',
  archive: 'Archive',
  file: 'File',
};

function kindFromMime(mime: string): FileKind | null {
  if (mime === 'application/pdf') return 'pdf';
  const slash = mime.indexOf('/');
  if (slash <= 0) return null;
  const top = mime.slice(0, slash);
  if (top === 'video' || top === 'audio' || top === 'image' || top === 'text') return top;
  return null;
}

export function fileKindInfo(name: string, mime?: string): FileKindInfo {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const kind =
    (ext.length > 0 ? KIND_BY_EXTENSION[ext] : undefined) ??
    (mime !== undefined ? (kindFromMime(mime) ?? undefined) : undefined) ??
    'file';
  return { kind, label: KIND_LABELS[kind] };
}

const FORMAT_LETTERS: Record<string, string> = {
  docx: 'DOC',
  xlsx: 'XLS',
  pptx: 'PPT',
  markdown: 'MD',
  yaml: 'YML',
  jsonl: 'JSON',
  jpeg: 'JPG',
};

/** The letters a file's mark carries, or '' when its name says no short format. */
export function fileMarkLabel(name: string): string {
  const ext = /[^/\\]\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
  const letters = FORMAT_LETTERS[ext] ?? ext.toUpperCase();
  return letters.length <= 4 ? letters : '';
}

/** What a viewed file is, and how big: "Image · 48 KB". */
export function fileSummary(name: string, size: number): string {
  const { label } = fileKindInfo(name);
  return size > 0 ? `${label} · ${formatFileSize(size)}` : label;
}

// Legacy temp saves are named file-<ts>-<rand>-<original name>, and a scheduled
// prompt's copies <uuid>--<original name>; durable object names stay hashes and
// their display names come from the attachment manifest.
const SAVED_COPY_PREFIX =
  /^(?:file-\d+-[0-9a-f]{8}-|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}--)/;

export function attachmentDisplayName(path: string): string {
  const base = pathFileName(path);
  const original = base.replace(SAVED_COPY_PREFIX, '');
  return original.length > 0 ? original : base;
}

/** A picture a tool returned, as the sidecar saves it: provider-sessions/images/tool-<hash>.<ext>. */
function isSavedToolImagePath(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/');
  return (
    parts.at(-3) === 'provider-sessions' &&
    parts.at(-2) === 'images' &&
    /^tool-[0-9a-f]{32}\.[a-z0-9]{1,16}$/.test(parts.at(-1) ?? '')
  );
}

/** A picture's own file name, or undefined when the app named it by a hash. */
export function pictureName(path: string): string | undefined {
  if (isDurableAttachmentPath(path) || isSavedToolImagePath(path)) return undefined;
  return attachmentDisplayName(path) || undefined;
}

/** Exactly userData/chat-attachments/objects/<sha256>.<ext>, POSIX or Windows separators. */
export function isDurableAttachmentPath(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/');
  return (
    parts.length >= 3 &&
    parts.at(-3) === 'chat-attachments' &&
    parts.at(-2) === 'objects' &&
    /^[0-9a-f]{64}\.[a-z0-9]{1,16}$/.test(parts.at(-1) ?? '')
  );
}

export function isDelimited(name: string): boolean {
  return /\.[ct]sv$/i.test(name);
}
