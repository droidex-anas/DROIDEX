import { lazy, Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { attachmentDisplayName } from '../../lib/fileKind';
import {
  attachmentFilePath,
  fileImageReference,
  imageSrc,
  isImageFilePath,
} from '../../lib/localImage';
import { File, Picture, Pictures } from '@droidex/icons';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  describeToolCall,
  isListingTool,
  stripAnsi,
  toolMeta,
  type ToolCallLabel,
} from '../../lib/tools';
import type { OpenReviewFileHandler } from '../../lib/reviewFocus';
import { isWorkspaceFilePath, pathFileName, resolveFilePath } from '../../lib/pathDisplay';
import { namesAFileName } from '../../lib/prosePaths';
import { searchResultFiles } from '../../lib/searchResultFiles';
import { useAttachmentDisplayName } from '../composer/useAttachmentDisplayName';
import { ImageLightbox } from '../media/ImageLightbox';
import { Expand } from './primitives';
import { useProseWorkspaceRoot, useReviewRoots } from './ProseFileLink';
import { ToolLine } from './toolLine';

// The brand icons are ~30KB of SVG paths; the transcript paints at first frame,
// so a chip shows a plain file glyph until they load.
const FileTypeIcon = lazy(() =>
  import('../FileTypeIcon').then((module) => ({ default: module.FileTypeIcon })),
);
// The viewer and its renderers (pdf.js, the document view) load on first open.
const FileViewer = lazy(() =>
  import('../files/FileViewer').then((module) => ({ default: module.FileViewer })),
);

// One row of chips before the rail folds the rest behind a count.
const CHIPS_SHOWN_INITIALLY = 4;

const CHIP_LOOK =
  'inline-flex h-control-sm select-none items-center gap-1.5 rounded-full bg-elevated/50 px-2.5 text-label transition-colors';

// A file a tool call touched, as a pill in its file type's icon and colour.
// Clickable chips keep the 28px hit target; a chip without a handler (the
// settings preview) is the same pill at rest, not a disabled control. A file
// still being read shimmers its name; `entering` gives a chip that lands while
// the turn runs its entrance, so history renders still. Review opens files in
// the workspace. A file the agent read opens wherever it lives: a picture in the
// image viewer, anything else outside the workspace in the file viewer. A file
// it only named, such as a search hit or a failed read, opens nowhere else.
function ToolFileChip({
  path,
  read,
  reading,
  entering,
  onOpen,
}: {
  path: string;
  read: boolean;
  reading: boolean;
  entering: boolean;
  onOpen?: OpenReviewFileHandler;
}) {
  const roots = useReviewRoots();
  const name = useAttachmentDisplayName(path);
  const [viewing, setViewing] = useState(false);
  // A relative path means the folder the agent ran in, which may be below the
  // worktree root; Review and the viewers get the file it resolves to.
  const file = resolveFilePath(path, roots.at(0));
  const inWorkspace = isWorkspaceFilePath(file, roots);
  const image =
    read && isImageFilePath(file) ? imageSrc(fileImageReference(file), roots.at(0)) : null;
  const elsewhere =
    read && image === null && !inWorkspace ? attachmentFilePath(file, roots.at(0)) : null;
  const body = (
    <>
      <Suspense fallback={<File className="size-icon-sm shrink-0 text-muted" aria-hidden />}>
        <FileTypeIcon filename={attachmentDisplayName(path)} className="size-icon-sm" />
      </Suspense>
      <span className={`max-w-40 truncate${reading ? ' shimmer-text' : ''}`}>{name}</span>
    </>
  );
  const look = `${CHIP_LOOK} text-secondary${entering ? ' chip-enter' : ''}`;
  const inViewer = image !== null || elsewhere !== null;
  if (!inViewer && !(onOpen && inWorkspace)) {
    return (
      <span title={path} className={look}>
        {body}
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        title={inViewer ? `View ${name}` : `Open ${path} in Review`}
        onClick={(e) => {
          e.stopPropagation();
          if (inViewer) setViewing(true);
          else onOpen?.(file);
        }}
        className={`${look} hover:bg-elevated hover:text-primary`}
      >
        {body}
      </button>
      {viewing && image !== null && (
        <ImageLightbox
          src={image}
          label={name}
          onClose={() => {
            setViewing(false);
          }}
        />
      )}
      {viewing &&
        elsewhere !== null &&
        // Portalled: a transcript row is transformed, which would pin a fixed
        // overlay inside it.
        createPortal(
          <Suspense fallback={null}>
            <FileViewer
              path={elsewhere}
              name={name}
              fileName={attachmentDisplayName(elsewhere)}
              onClose={() => {
                setViewing(false);
              }}
            />
          </Suspense>,
          document.body,
        )}
    </>
  );
}

// The rail's own control ("+3 more", "Show less"), shaped like its chips.
function FoldChip({
  expanded,
  onToggle,
  children,
}: {
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={`${CHIP_LOOK} tabular-nums text-muted hover:bg-elevated hover:text-secondary`}
    >
      {children}
    </button>
  );
}

// The first row of chips, with the rest unfolding below behind the count and
// folding back up behind "Show less".
function ToolFileChipRail({
  paths,
  read,
  reading,
  live,
  onOpenReviewFile,
}: {
  paths: string[];
  read: Set<string>;
  reading: Set<string>;
  live: boolean;
  onOpenReviewFile?: OpenReviewFileHandler;
}) {
  const [showAll, setShowAll] = useState(false);
  const first = paths.slice(0, CHIPS_SHOWN_INITIALLY);
  const rest = paths.slice(CHIPS_SHOWN_INITIALLY);
  const chip = (path: string) => (
    <ToolFileChip
      key={path}
      path={path}
      read={read.has(path)}
      reading={reading.has(path)}
      entering={live}
      onOpen={onOpenReviewFile}
    />
  );
  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {first.map(chip)}
        {rest.length > 0 && !showAll && (
          <FoldChip
            expanded={false}
            onToggle={() => {
              setShowAll(true);
            }}
          >
            +{rest.length} more
          </FoldChip>
        )}
      </div>
      <Expand open={showAll && rest.length > 0}>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {rest.map(chip)}
          <FoldChip
            expanded
            onToggle={() => {
              setShowAll(false);
            }}
          >
            Show less
          </FoldChip>
        </div>
      </Expand>
    </>
  );
}

// A tool call with the result it correlated to, when one has landed.
export interface ExplorationCall {
  event: TranscriptEvent;
  result?: TranscriptEvent;
}

export function imageRead(count: number) {
  return {
    icon: count === 1 ? Picture : Pictures,
    target: count === 1 ? '1 image' : `${String(count)} images`,
  };
}

function describeFilesCall({ event, result }: ExplorationCall) {
  const { cat } = toolMeta(event.toolName, event.toolArgs);
  const call = describeToolCall(event.toolName, event.toolArgs);
  const listing = isListingTool(event.toolName);
  const targetFile =
    call.objectKind === 'path' && !listing && namesAFileName(pathFileName(call.object))
      ? call.object
      : null;
  // A failed call names no files; an interrupted one may already name some.
  // A read's output is the file's contents, not a result list, so only
  // searches and listings parse files out of their output.
  const parsed =
    result?.isError || !result?.text || (cat === 'read' && !listing)
      ? []
      : searchResultFiles(result.text);
  return { cat, call, targetFile, parsed, result };
}

type FilesCallMeta = ReturnType<typeof describeFilesCall>;

// A burst speaks with its shared vocabulary: a pure read run is "Read N
// files", a pure search run keeps its patterns, a mix is "Explored". The count
// names unique files (the chips), never calls, so the row can never claim more
// files than it shows.
function burstLabel(metas: FilesCallMeta[], fileCount: number): ToolCallLabel {
  const files = `${String(fileCount)} ${fileCount === 1 ? 'file' : 'files'}`;
  let verb = 'Explored';
  let liveVerb = 'Exploring';
  let target = fileCount > 0 ? files : '';
  if (metas.every((m) => m.cat === 'read')) {
    verb = 'Read';
    liveVerb = 'Reading';
  } else if (metas.every((m) => m.cat === 'search')) {
    verb = 'Searched';
    liveVerb = 'Searching';
    target = [...new Set(metas.map((m) => m.call.object).filter(Boolean))].join(', ');
  }
  return { verb, liveVerb, object: target, objectKind: target ? 'text' : 'none' };
}

/* ── Calls that name files (codebase searches, reads, directory listings) as
   one row with the files as clickable chips underneath instead of a raw output
   dump. A single call keeps its own sentence, folding a read's file into its
   chip so it appears once (a listing keeps its directory on the row). A burst
   of consecutive calls is one exploration gesture and pools its files into one
   rail. The row is visual-only: the chips open the files in Review, a failure
   surfaces inline, and while the turn runs the verb shimmers, each file chips
   in as its call starts and shimmers until its read lands. One component owns
   both shapes so a row growing from one call into a burst never remounts. ── */
export function ToolFilesCard({
  calls,
  live = false,
  onOpenReviewFile,
}: {
  calls: ExplorationCall[];
  live?: boolean;
  onOpenReviewFile?: OpenReviewFileHandler;
}) {
  const metas = calls.map(describeFilesCall);
  const root = useProseWorkspaceRoot();
  // A search names files from the workspace down and a read in full, so one
  // file is one chip however it was named.
  const named = new Set<string>();
  const files = [
    ...metas.flatMap((m) => (m.targetFile ? [m.targetFile] : [])),
    ...metas.flatMap((m) => m.parsed),
  ].filter((path) => {
    const file = resolveFilePath(path, root);
    if (named.has(file)) return false;
    named.add(file);
    return true;
  });
  const reading = new Set(
    metas.flatMap((m) => (live && !m.result && m.targetFile ? [m.targetFile] : [])),
  );
  const read = new Set(
    metas.flatMap((m) =>
      m.cat === 'read' && m.targetFile && m.result && !m.result.isError && !m.result.interrupted
        ? [m.targetFile]
        : [],
    ),
  );
  const single = metas.length === 1 ? metas[0] : null;
  const imagesRead =
    files.length > 0 &&
    metas.every(
      (m) =>
        (live || m.result) &&
        !m.result?.isError &&
        !m.result?.interrupted &&
        m.cat === 'read' &&
        m.targetFile &&
        isImageFilePath(m.targetFile),
    )
      ? imageRead(files.length)
      : null;
  const failed = metas.filter((m) => m.result?.isError);
  const errorOutput = failed
    .map((m) => stripAnsi(m.result?.text ?? '').trimEnd())
    .filter(Boolean)
    .join('\n\n');
  let label = single ? undefined : burstLabel(metas, files.length);
  if (imagesRead) {
    label = {
      verb: 'Viewed',
      liveVerb: 'Viewing',
      object: imagesRead.target,
      objectKind: 'text',
      source: single?.call.source,
    };
  }
  return (
    <ToolLine
      event={calls[0].event}
      icon={imagesRead?.icon}
      label={label}
      output={errorOutput}
      error={failed.length > 0}
      interrupted={metas.some((m) => m.result?.interrupted === true)}
      running={live && metas.some((m) => !m.result)}
      expandable={false}
      onOpenReviewFile={onOpenReviewFile}
      hideTarget={single?.targetFile != null && !imagesRead}
      summaryRow={
        <Expand open={files.length > 0 && !imagesRead}>
          <ToolFileChipRail
            paths={files}
            read={read}
            reading={reading}
            live={live}
            onOpenReviewFile={onOpenReviewFile}
          />
        </Expand>
      }
    />
  );
}
