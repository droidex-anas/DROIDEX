// Read-only Markdown viewer for what cannot be edited in place: attachments and
// files too large to open whole. Editable documents use DocPage.

import { useMemo, useRef } from 'react';
import { Markdown } from '../Markdown';
import { cn } from '../ui/cn';
import {
  extractMarkdownHeadings,
  headingElement,
  type MarkdownHeading,
} from '../../lib/markdownHeadings';
import { DOC_FONT_CLASS, DOC_WIDTH_CLASS, useDocPreferences } from './docPreferences';
import { DocumentViewControls } from './DocumentViewControls';

interface DocumentViewerProps {
  markdown: string;
  notice?: string | null;
}

export function DocumentViewer({ markdown, notice }: DocumentViewerProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { prefs, canZoomOut, canZoomIn, zoomOut, zoomIn, resetZoom, cycleWidth, cycleFontStyle } =
    useDocPreferences();

  const headings = useMemo(() => extractMarkdownHeadings(markdown), [markdown]);

  const handleSelectHeading = (heading: MarkdownHeading) => {
    const container = scrollerRef.current;
    if (!container) return;
    headingElement(container, heading)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex h-10 shrink-0 select-none items-center justify-between gap-2 bg-bg/90 px-3 [container-type:inline-size] frosted">
        <DocumentViewControls
          scale={prefs.scale}
          width={prefs.width}
          fontStyle={prefs.fontStyle}
          canZoomOut={canZoomOut}
          canZoomIn={canZoomIn}
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          onResetZoom={resetZoom}
          onCycleWidth={cycleWidth}
          onCycleFontStyle={cycleFontStyle}
          headings={headings}
          onSelectHeading={handleSelectHeading}
          tooltipPlacement="bottom"
        />
        {headings.length > 0 && (
          <span className="truncate text-caption tabular-nums text-muted [@container(max-width:419px)]:hidden">
            {headings.length} {headings.length === 1 ? 'section' : 'sections'}
          </span>
        )}
      </div>

      {notice && (
        <div className="shrink-0 bg-surface/80 px-4 py-1.5 text-caption text-pretty tabular-nums text-warning">
          {notice}
        </div>
      )}

      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-auto px-6 py-6 sm:px-8">
        <div
          className={cn(
            'mx-auto min-w-0 select-text',
            DOC_WIDTH_CLASS[prefs.width],
            DOC_FONT_CLASS[prefs.fontStyle],
          )}
          style={{ zoom: prefs.scale }}
        >
          {markdown.trim() ? (
            <Markdown specMode allowGeneratedContent={false}>
              {markdown}
            </Markdown>
          ) : (
            <p className="text-body text-muted">Empty document.</p>
          )}
        </div>
      </div>
    </div>
  );
}
