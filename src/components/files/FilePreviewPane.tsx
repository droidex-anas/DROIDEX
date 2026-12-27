import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { ExternalLink, FolderOpen } from '@droidex/icons';
import { Highlight } from 'prism-react-renderer';
import { readFilePreview } from '../../lib/desktop';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { resolveFilePresentation } from '../../lib/filePresentation';
import { parseDelimitedText } from '../../lib/filePreview';
import { ipcErrorMessage } from '../../lib/ipcError';
import { formatFileSize } from '../../lib/fileSize';
import { pathFileName } from '../../lib/pathDisplay';
import type { FileLine } from '../../lib/utilityPanel';
import { DocumentViewer } from '../documents/DocumentViewer';
import { downloadBlobImage } from '../media/downloadImage';
import { CODE_THEME, HIGHLIGHT_CHAR_LIMIT } from '../codeTheme';
import { Button } from '../ui/Button';
import { DocxPreview } from './DocxPreview';
import { FileMark } from './FileMark';
import { ImageStage } from './ImageStage';
import { MarkdownFilePage } from './MarkdownFilePage';
import { MediaPreview } from './MediaPreview';
import { PdfPreview } from './PdfPreview';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';
import { PreviewTable, TABLE_COL_LIMIT, TABLE_ROW_LIMIT } from './PreviewTable';
import { XlsxPreview } from './XlsxPreview';

const TEXT_CHAR_LIMIT = 250_000;

interface FilePreviewPaneProps {
  accessToken: string;
  relative: string;
  fileLine?: FileLine | null;
  refreshGeneration?: number | string;
  /** Absent where the file lives on another machine (a Remote client): nothing to open it with. */
  onOpenExternal?: () => void;
  onReveal?: () => void;
}

type PreviewState =
  | { accessToken: string; relative: string; kind: 'error'; message: string }
  | {
      accessToken: string;
      relative: string;
      kind: 'ready';
      payload: FilePreviewPayload;
    };

const SHOWN_ROW = 'rounded-md bg-active';

const EMPTY_BYTES = new Uint8Array();

function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown', 'mdx']);
const TABULAR_EXTENSIONS = new Set(['csv', 'tsv']);

export function FilePreviewPane({
  accessToken,
  relative,
  fileLine,
  refreshGeneration = 0,
  onOpenExternal,
  onReveal,
}: FilePreviewPaneProps) {
  const [state, setState] = useState<PreviewState | null>(null);

  useEffect(() => {
    if (!accessToken || !relative) return;
    let cancelled = false;
    readFilePreview(accessToken, relative)
      .then((payload) => {
        if (!cancelled) {
          setState((previous) => {
            if (
              previous?.kind === 'ready' &&
              previous.accessToken === accessToken &&
              previous.relative === relative &&
              samePreviewPayload(previous.payload, payload)
            )
              return previous;
            return {
              accessToken,
              relative,
              kind: 'ready',
              payload,
            };
          });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            accessToken,
            relative,
            kind: 'error',
            message: ipcErrorMessage(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accessToken, relative, refreshGeneration]);

  if (!relative) {
    return (
      <PreviewFrame>
        <div className="flex h-full items-center justify-center px-6 text-center text-body text-pretty text-muted">
          Select a file to preview.
        </div>
      </PreviewFrame>
    );
  }

  // A result belongs to the path it was read for. Until the selected file's
  // result arrives the pane shows the loading state, never the previous file:
  // the header, breadcrumbs and actions around the pane already name the new
  // one, and rendering old text under a new name flashed Markdown as source.
  const current = state?.accessToken === accessToken && state.relative === relative ? state : null;
  if (!current) {
    return (
      <PreviewFrame>
        <PreviewLoading label="Loading preview…" />
      </PreviewFrame>
    );
  }
  if (current.kind === 'error') {
    return (
      <PreviewFrame>
        <PreviewProblem
          title={`Couldn't preview ${pathFileName(relative)}`}
          detail={current.message}
        >
          {onOpenExternal && (
            <Button size="sm" icon={ExternalLink} className="mt-2" onClick={onOpenExternal}>
              Open externally
            </Button>
          )}
        </PreviewProblem>
      </PreviewFrame>
    );
  }
  return (
    <PreviewFrame>
      <FilePreviewBody
        key={JSON.stringify([accessToken, relative])}
        payload={current.payload}
        fileName={pathFileName(relative)}
        file={current}
        fileLine={fileLine}
        onOpenExternal={onOpenExternal}
        onReveal={onReveal}
      />
    </PreviewFrame>
  );
}

function samePreviewPayload(left: FilePreviewPayload, right: FilePreviewPayload): boolean {
  return (
    (left.data === right.data ||
      (left.encoding === 'binary' &&
        right.encoding === 'binary' &&
        left.ctimeMs === right.ctimeMs &&
        left.totalSize === right.totalSize)) &&
    left.category === right.category &&
    left.totalSize === right.totalSize &&
    left.ctimeMs === right.ctimeMs &&
    left.sizeCapBytes === right.sizeCapBytes &&
    left.previewable === right.previewable &&
    left.oversize === right.oversize &&
    left.reason === right.reason &&
    left.encoding === right.encoding &&
    left.text === right.text
  );
}

function PreviewFrame({ children }: { children: ReactNode }) {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg">
      <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
    </section>
  );
}

export function FilePreviewBody({
  payload,
  fileName,
  file,
  fileLine,
  onOpenExternal,
  onReveal,
}: {
  payload: FilePreviewPayload;
  fileName: string;
  // Where the file is in the workspace; Markdown there can be edited.
  file?: { accessToken: string; relative: string };
  fileLine?: FileLine | null;
  // Absent for attachments: opening a file the renderer named in its default
  // app is not something the viewer offers, and its header shows the folder.
  onOpenExternal?: () => void;
  onReveal?: () => void;
}) {
  const canPreview = payload.previewable && !payload.oversize;
  const bytes = (canPreview ? payload.data : undefined) ?? EMPTY_BYTES;

  if (!canPreview) {
    return (
      <FallbackNotice
        payload={payload}
        fileName={fileName}
        onOpenExternal={onOpenExternal}
        onReveal={onReveal}
      />
    );
  }

  switch (payload.category) {
    case 'text':
      return (
        <TextPreview
          text={payload.text ?? ''}
          fileName={fileName}
          file={file}
          fileLine={fileLine}
        />
      );
    case 'image':
      return <ImagePreview bytes={bytes} fileName={fileName} />;
    case 'pdf':
      return <PdfPreview bytes={bytes} />;
    case 'docx':
      return <DocxPreview bytes={bytes} />;
    case 'xlsx':
      return <XlsxPreview bytes={bytes} />;
    case 'video':
    case 'audio':
      return (
        <MediaPreview
          kind={payload.category}
          bytes={bytes}
          fileName={fileName}
          onReveal={onReveal}
        />
      );
    default:
      return (
        <FallbackNotice
          payload={payload}
          fileName={fileName}
          onOpenExternal={onOpenExternal}
          onReveal={onReveal}
        />
      );
  }
}

function FallbackNotice({
  payload,
  fileName,
  onOpenExternal,
  onReveal,
}: {
  payload: FilePreviewPayload;
  fileName: string;
  onOpenExternal?: () => void;
  onReveal?: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
      <FileMark name={fileName} large />
      <div className="space-y-1">
        <p className="text-prose font-semibold text-balance text-primary">
          {payload.oversize ? 'This file is too large to preview' : 'No preview for this file'}
        </p>
        <p className="max-w-sm text-body text-pretty text-muted">
          {payload.oversize
            ? `It is ${formatFileSize(payload.totalSize)}, and previews go up to ${formatFileSize(payload.sizeCapBytes)}.`
            : "DROIDEX can't show this kind of file here."}
        </p>
      </div>
      {(onOpenExternal ?? onReveal) && (
        <div className="flex items-center gap-2">
          {onOpenExternal && (
            <Button icon={ExternalLink} onClick={onOpenExternal}>
              Open externally
            </Button>
          )}
          {onReveal && (
            <Button variant="ghost" icon={FolderOpen} onClick={onReveal}>
              Show in folder
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function TextPreview({
  text,
  fileName,
  file,
  fileLine,
}: {
  text: string;
  fileName: string;
  file?: { accessToken: string; relative: string };
  fileLine?: FileLine | null;
}) {
  const ext = extensionOf(fileName);
  const isMarkdown = MARKDOWN_EXTENSIONS.has(ext);
  const isTabular = TABULAR_EXTENSIONS.has(ext);

  const truncated = text.length > TEXT_CHAR_LIMIT;
  const visibleText = truncated ? text.slice(0, TEXT_CHAR_LIMIT) : text;

  if (isTabular) {
    return (
      <CsvPreview
        text={visibleText}
        delimiter={ext === 'tsv' ? '\t' : ','}
        truncated={truncated}
        originalLength={text.length}
      />
    );
  }

  if (isMarkdown && file && !truncated) {
    return (
      <MarkdownFilePage
        accessToken={file.accessToken}
        relative={file.relative}
        fileName={fileName}
        text={text}
      />
    );
  }

  if (isMarkdown) {
    const notice = truncated
      ? `Showing first ${formatFileSize(visibleText.length)} of ${formatFileSize(text.length)} (truncated for performance).`
      : null;
    return <DocumentViewer markdown={visibleText} notice={notice} />;
  }

  return (
    <div className="h-full overflow-auto" tabIndex={0}>
      {truncated && (
        <div className="sticky top-0 z-10 bg-surface/80 px-3 py-1.5 text-caption text-pretty tabular-nums text-warning frosted">
          Showing first {formatFileSize(visibleText.length)} of {formatFileSize(text.length)}{' '}
          (truncated for performance).
        </div>
      )}
      <SyntaxCodePreview code={visibleText} fileName={fileName} fileLine={fileLine} />
    </div>
  );
}

function SyntaxCodePreview({
  code,
  fileName,
  fileLine,
}: {
  code: string;
  fileName: string;
  fileLine?: FileLine | null;
}) {
  const shownRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (fileLine) shownRow.current?.scrollIntoView({ block: 'center' });
  }, [fileLine]);
  const language = resolveFilePresentation(fileName).language;
  if (!language || code.length > HIGHLIGHT_CHAR_LIMIT) {
    return (
      <pre className="px-4 py-3 font-mono text-code text-secondary">
        <code className="whitespace-pre-wrap break-all">
          {fileLine ? <PlainCodeAtLine code={code} line={fileLine.line} rowRef={shownRow} /> : code}
        </code>
      </pre>
    );
  }

  return (
    <Highlight theme={CODE_THEME} code={code} language={language}>
      {({ tokens, getLineProps, getTokenProps, className, style }) => (
        <pre
          className={`${className} min-w-0 px-2 py-3 font-mono text-code`}
          style={{ ...style, background: 'transparent' }}
        >
          {tokens.map((line, lineIndex) => {
            const lineProps = getLineProps({ line });
            const shown = lineIndex + 1 === fileLine?.line;
            return (
              <div
                {...lineProps}
                key={lineIndex}
                ref={shown ? shownRow : undefined}
                aria-current={shown || undefined}
                className={`${lineProps.className} flex min-w-0 ${shown ? SHOWN_ROW : ''}`}
              >
                <span className="w-9 shrink-0 select-none pr-3 text-right text-muted/50">
                  {lineIndex + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                  {line.map((token, tokenIndex) => (
                    <span {...getTokenProps({ token })} key={tokenIndex} />
                  ))}
                </span>
              </div>
            );
          })}
        </pre>
      )}
    </Highlight>
  );
}

// Splits out only the asked-for line: this path is for files too long, or of a
// kind unknown to the highlighter, to draw row by row.
function PlainCodeAtLine({
  code,
  line,
  rowRef,
}: {
  code: string;
  line: number;
  rowRef: Ref<HTMLDivElement>;
}) {
  const lines = code.split('\n');
  if (line < 1 || line > lines.length) return code;
  const before = lines.slice(0, line - 1).join('\n');
  const after = lines.slice(line).join('\n');
  return (
    <>
      {before}
      <div ref={rowRef} aria-current className={SHOWN_ROW}>
        {`${lines[line - 1]}\n`}
      </div>
      {after}
    </>
  );
}

function CsvPreview({
  text,
  delimiter,
  truncated,
  originalLength,
}: {
  text: string;
  delimiter: string;
  truncated: boolean;
  originalLength: number;
}) {
  const rows = useMemo(
    () => parseDelimitedText(text, delimiter, TABLE_ROW_LIMIT, TABLE_COL_LIMIT),
    [text, delimiter],
  );
  return (
    <div className="flex h-full flex-col overflow-hidden">
      {truncated && (
        <div className="shrink-0 bg-surface px-3 py-1.5 text-caption text-pretty tabular-nums text-warning">
          Showing first {formatFileSize(text.length)} of {formatFileSize(originalLength)} (truncated
          for performance).
        </div>
      )}
      <PreviewTable rows={rows} />
      {(rows.length >= TABLE_ROW_LIMIT ||
        (rows[rows.length - 1]?.length ?? 0) >= TABLE_COL_LIMIT) && (
        <div className="shrink-0 bg-surface px-3 py-1 text-caption text-pretty tabular-nums text-muted">
          Limited to {TABLE_ROW_LIMIT} rows × {TABLE_COL_LIMIT} columns.
        </div>
      )}
    </div>
  );
}

function ImagePreview({ bytes, fileName }: { bytes: Uint8Array; fileName: string }) {
  const [url, setUrl] = useState('');
  const blob = useMemo(
    () => new Blob([bytes as unknown as BlobPart], { type: imageMimeType(fileName) }),
    [bytes, fileName],
  );
  const download = useCallback(() => downloadBlobImage(blob, fileName), [blob, fileName]);
  useEffect(() => {
    const blobUrl = URL.createObjectURL(blob);
    setUrl(blobUrl);
    return () => {
      URL.revokeObjectURL(blobUrl);
    };
  }, [blob]);
  if (!bytes.length) return <PreviewProblem title="Couldn't open this image" />;
  if (!url) return null;
  return (
    <ImageStage
      src={url}
      label={fileName}
      vector={extensionOf(fileName) === 'svg'}
      onDownload={download}
    />
  );
}

function imageMimeType(fileName: string): string {
  switch (extensionOf(fileName)) {
    case 'svg':
      return 'image/svg+xml';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'bmp':
      return 'image/bmp';
    case 'avif':
      return 'image/avif';
    case 'ico':
      return 'image/x-icon';
    default:
      return 'image/png';
  }
}
