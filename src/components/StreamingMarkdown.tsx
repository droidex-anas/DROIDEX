import { memo, useMemo, useRef } from 'react';

import { useSmoothStreamingText } from '../hooks/streamingText';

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
  if (live && kind === 'fence') {
    const body = pendingFenceBody(source);
    // AppBlock runs whatever is not building, and an unfinished fence must never run.
    if (flags.allowGeneratedContent && fenceInfo === 'app') {
      return <AppBlock source={body} isBuilding isCutOff={flags.cutOffAppBlocks} />;
    }
    return (
      <CodeCard
        code={body}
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
  return (
    <div className={markdownShellClass(specMode)}>
      {document.completedBlocks.map((block) => (
        <FrozenMarkdownBlock
          key={block.id}
          block={block}
          specMode={specMode}
          allowGeneratedContent={flags.allowGeneratedContent}
          cutOffAppBlocks={flags.cutOffAppBlocks}
        />
      ))}
      {document.pendingSource ? (
        <PendingMarkdown
          source={document.pendingSource}
          live={live}
          kind={document.pendingKind}
          fenceInfo={document.pendingFenceInfo}
          specMode={specMode}
          {...flags}
        />
      ) : null}
    </div>
  );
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
