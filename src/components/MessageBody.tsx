import { lazy, memo, useEffect } from 'react';

import { hasAppBlock, hasIncompleteAppBlock } from './appBlockRuntime';
import { splitJsonRender, hasJsonRender } from './jsonRenderSegments';
import { StreamingMarkdown } from './StreamingMarkdown';
import { LazyBoundary } from './ui/LazyBoundary';
import { parseTruncatedTail } from '../lib/tools';

const loadJsonRender = async () => {
  const module = await import('./JsonRender');
  return { default: module.JsonRender };
};
const LazyJsonRender = lazy(loadJsonRender);

// The speculative warm-up swallows only its own rejection branch; rendering
// still invokes the loader through React.lazy so failures reach LazyBoundary.
function preloadJsonRender() {
  void loadJsonRender().catch(() => undefined);
}

function JsonRenderLoadFailure() {
  return (
    <div className="my-2.5 rounded-lg bg-elevated/50 px-3 py-2.5" role="alert">
      <div className="text-label text-muted">Rendered content could not be loaded</div>
      <div className="mt-1 text-caption text-secondary">Reload the window to retry.</div>
    </div>
  );
}

function JsonRenderLoading() {
  return (
    <div
      role="status"
      aria-label="Loading rendered content"
      className="my-2.5 w-full max-w-full rounded-lg bg-surface px-3 py-3"
    >
      <div className="space-y-2.5" aria-hidden="true">
        <div className="skeleton-block h-3" style={{ width: '42%' }} />
        <div className="skeleton-block h-3" style={{ width: '86%' }} />
        <div className="skeleton-block h-3" style={{ width: '64%' }} />
      </div>
    </div>
  );
}

export const MessageBody = memo(function MessageBody({
  text,
  live,
}: {
  text: string;
  live: boolean;
}) {
  const { body, truncatedChars } = parseTruncatedTail(text);
  const containsJsonRender = hasJsonRender(body);
  useEffect(() => {
    if (containsJsonRender) preloadJsonRender();
  }, [containsJsonRender]);

  const buildingAppBlocks = live && hasAppBlock(body);
  const cutOffAppBlocks = !live && truncatedChars !== null && hasIncompleteAppBlock(body);
  if (!containsJsonRender) {
    return (
      <StreamingMarkdown
        source={body}
        live={live}
        buildingAppBlocks={buildingAppBlocks}
        cutOffAppBlocks={cutOffAppBlocks}
      />
    );
  }
  const segments = splitJsonRender(body);
  return (
    <>
      {segments.map((seg, i) => {
        if (seg.type === 'json-render') {
          return (
            <LazyBoundary key={i} loading={<JsonRenderLoading />} error={<JsonRenderLoadFailure />}>
              <LazyJsonRender source={seg.value} />
            </LazyBoundary>
          );
        }
        if (!seg.value.trim()) return null;
        return (
          <StreamingMarkdown
            key={i}
            source={seg.value}
            live={live}
            buildingAppBlocks={buildingAppBlocks}
            cutOffAppBlocks={cutOffAppBlocks}
          />
        );
      })}
    </>
  );
});
