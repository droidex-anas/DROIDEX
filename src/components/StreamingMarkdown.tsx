import { memo, useMemo, useRef } from 'react';

import { useSmoothStreamingText } from '../hooks/streamingText';
import { hasCompleteAppBlock } from '../lib/appBlocks';

import { AppBlock } from './AppBlock';
import {
  Markdown,
  MarkdownTree,
  markdownFenceOptions,
  markdownShellClass,
  type MarkdownFenceFlags,
} from './Markdown';
import { CodeCard } from './MarkdownCode';
import {
  mayHaveMarkdownReferenceDefinitions,
  ingestStreamingMarkdown,
  joinPictureRuns,
  pendingFenceBody,
  streamingBlockId,
  type StreamingBlock,
  type StreamingDocument,
} from '../lib/streamingMarkdown';

export interface StreamingMarkdownProps {
  source: string;
  live: boolean;
  specMode?: boolean;
  allowGeneratedContent?: boolean;
  buildingAppBlocks?: boolean;
  cutOffAppBlocks?: boolean;
}

function useStreamingDocument(source: string): StreamingDocument {
  const previousRef = useRef<{ source: string; document: StreamingDocument } | null>(null);
  const result = ingestStreamingMarkdown(previousRef.current, source);
  previousRef.current = { source, document: result.document };
  return useMemo(() => joinPictureRuns(result.document), [result.document]);
}

const FrozenMarkdownBlock = memo(function FrozenMarkdownBlock({
  block,
  specMode,
  allowGeneratedContent,
  cutOffAppBlocks,
}: {
  block: StreamingBlock;
  specMode: boolean;
  allowGeneratedContent: boolean;
  cutOffAppBlocks: boolean;
}) {
  const fenceOptions = useMemo(
    () =>
      markdownFenceOptions(block.source, {
        allowGeneratedContent,
        buildingAppBlocks: false,
        cutOffAppBlocks,
      }),
    [allowGeneratedContent, block.source, cutOffAppBlocks],
  );
  return (
    <MarkdownTree specMode={specMode} fenceOptions={fenceOptions} cacheOutput>
      {block.source}
    </MarkdownTree>
  );
});

// Incoming tokens can render before the next reveal frame. Scalar props let
// that unchanged displayed source keep its parsed tree.
const PendingMarkdown = memo(function PendingMarkdown({
  source,
  live,
  kind,
  fenceInfo,
  specMode,
  ...flags
}: {
  source: string;
  live: boolean;
  kind: StreamingDocument['pendingKind'];
  fenceInfo: string | undefined;
  specMode: boolean;
} & MarkdownFenceFlags) {
  // Settlement makes EOF final, including a closing fence without a trailing newline.
  const isApp = flags.allowGeneratedContent && fenceInfo === 'app';
  if (live && kind === 'fence' && !isApp) {
    return (
      <CodeCard
        code={pendingFenceBody(source)}
        className={fenceInfo ? `language-${fenceInfo}` : undefined}
        specMode={specMode}
      />
    );
  }
  const fenceOptions = markdownFenceOptions(source, flags);
  return (
    <MarkdownTree specMode={specMode} fenceOptions={fenceOptions}>
      {source}
    </MarkdownTree>
  );
});

// An App keeps this one element from its first line to long after its fence has
// closed, so the drawing of it can hand over to the App itself.
const StreamedApp = memo(function StreamedApp({
  source,
  isOpen,
  isCutOff,
}: {
  source: string;
  isOpen: boolean;
  isCutOff: boolean;
}) {
  // An unfinished fence must never run, and AppBlock runs whatever is not building.
  const isComplete = !isOpen && hasCompleteAppBlock(source);
  return (
    <AppBlock
      // Without its closing fence, even one that has only half arrived.
      source={pendingFenceBody(source).replace(/(?:^|\r?\n) {0,3}(?:`+|~+)\s*$/, '')}
      isBuilding={isOpen}
      isCutOff={!isComplete && (isCutOff || !isOpen)}
    />
  );
});

// A fence inside a quote or a list carries their marks on every line, which only
// the full parse takes off.
function isStandaloneApp(source: string, fenceInfo: string | undefined): boolean {
  return fenceInfo === 'app' && /^[`~]/.test(source);
}

function LiveStreamingMarkdown({
  source,
  live,
  specMode,
  flags,
}: {
  source: string;
  live: boolean;
  specMode: boolean;
  flags: MarkdownFenceFlags;
}) {
  const shown = useSmoothStreamingText(source, live);
  const document = useStreamingDocument(shown);
  const { pendingSource, pendingFenceInfo } = document;
  const app = (id: string, appSource: string, isOpen: boolean) => (
    <StreamedApp key={id} source={appSource} isOpen={isOpen} isCutOff={flags.cutOffAppBlocks} />
  );
  const blocks = document.completedBlocks.map((block) =>
    flags.allowGeneratedContent && isStandaloneApp(block.source, block.fenceInfo) ? (
      app(block.id, block.source, false)
    ) : (
      <FrozenMarkdownBlock
        key={block.id}
        block={block}
        specMode={specMode}
        allowGeneratedContent={flags.allowGeneratedContent}
        cutOffAppBlocks={flags.cutOffAppBlocks}
      />
    ),
  );
  if (flags.allowGeneratedContent && isStandaloneApp(pendingSource, pendingFenceInfo)) {
    blocks.push(app(streamingBlockId(shown.length - pendingSource.length), pendingSource, live));
  } else if (pendingSource) {
    blocks.push(
      <PendingMarkdown
        key="pending"
        source={pendingSource}
        live={live}
        kind={document.pendingKind}
        fenceInfo={pendingFenceInfo}
        specMode={specMode}
        {...flags}
      />,
    );
  }
  return <div className={markdownShellClass(specMode)}>{blocks}</div>;
}

function StreamingMarkdownImpl({
  source,
  live,
  specMode = false,
  allowGeneratedContent = true,
  buildingAppBlocks = false,
  cutOffAppBlocks = false,
}: StreamingMarkdownProps) {
  const flags: MarkdownFenceFlags = {
    allowGeneratedContent,
    buildingAppBlocks,
    cutOffAppBlocks,
  };
  const streamedOnThisMount = useRef(live);
  if (live) streamedOnThisMount.current = true;
  // Definitions are document-scoped, so text containing one needs the canonical
  // parse. Otherwise the incremental blocks are already the same parse; keeping
  // them after settlement preserves mounted apps, diagrams, and images. Rows
  // first mounted settled still use the canonical output cache.
  if (mayHaveMarkdownReferenceDefinitions(source) || (!live && !streamedOnThisMount.current)) {
    return (
      <Markdown specMode={specMode} {...flags}>
        {source}
      </Markdown>
    );
  }
  return <LiveStreamingMarkdown source={source} live={live} specMode={specMode} flags={flags} />;
}

export const StreamingMarkdown = memo(StreamingMarkdownImpl);
