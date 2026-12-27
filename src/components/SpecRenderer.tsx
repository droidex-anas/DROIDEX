import { useMemo } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Markdown } from './Markdown';
import { svgImageAlternative, svgImageSrc } from '../lib/svgMarkup';
import { Diagram } from '@droidex/icons';
import { EASE_SMOOTH_OUT } from '../lib/motion';

interface Segment {
  type: 'text' | 'svg';
  content: string;
}

// Arrival motion (docs/design-system/feel.md): 200ms smooth-out, staggered
// 30ms per card, rising 8px.

// A drawn fence, any other code, or an <svg> written straight into the text.
// Code matches before the <svg> inside it, so what a fence or a code span
// quotes stays code.
const DRAWING_OR_CODE =
  /```(svg|mermaid)\n([\s\S]*?)```|(`{3,}|~{3,})[\s\S]*?\3|`[^`\n]+`|<svg\b(?:(?!```)[\s\S])*?<\/svg>/g;

function parseSpecSegments(markdown: string): Segment[] {
  const segments: Segment[] = [];
  let last = 0;
  for (const match of markdown.matchAll(DRAWING_OR_CODE)) {
    const [whole, fence, fenced] = match;
    if (!fence && !whole.startsWith('<svg')) continue;
    if (match.index > last) {
      segments.push({ type: 'text', content: markdown.slice(last, match.index) });
    }
    const content = fence ? fenced.trim() : whole;
    segments.push(
      // Markdown draws a Mermaid fence itself; on its own it is spaced as a drawing.
      fence === 'mermaid'
        ? { type: 'text', content: '```mermaid\n' + content + '\n```' }
        : { type: 'svg', content },
    );
    last = match.index + whole.length;
  }
  if (last < markdown.length || segments.length === 0) {
    segments.push({ type: 'text', content: markdown.slice(last) });
  }
  return segments;
}

function SvgVisualCard({ svgContent, index }: { svgContent: string; index: number }) {
  const reduceMotion = useReducedMotion();
  const image = useMemo(
    () => ({
      src: svgImageSrc(svgContent),
      alt: svgImageAlternative(svgContent),
    }),
    [svgContent],
  );

  return (
    <motion.div
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: EASE_SMOOTH_OUT, delay: Math.min(index * 0.03, 0.3) }}
      className="rounded-lg bg-elevated p-4"
    >
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 text-label text-muted">
          <Diagram aria-hidden="true" className="size-icon-sm" />
          Diagram
        </span>
        <span className="text-caption text-muted">SVG</span>
      </div>
      <div className="flex min-h-24 items-center justify-center pt-3">
        <img className="block h-auto w-full rounded-md" src={image.src} alt={image.alt} />
      </div>
    </motion.div>
  );
}

export function SpecRenderer({ content }: { content: string }) {
  const segments = useMemo(() => parseSpecSegments(content), [content]);

  return (
    <div className="space-y-6">
      {segments.map((seg, i) =>
        seg.type === 'text' ? (
          <div key={i} className="spec-text">
            <Markdown specMode>{seg.content}</Markdown>
          </div>
        ) : (
          <SvgVisualCard key={i} svgContent={seg.content} index={i} />
        ),
      )}
    </div>
  );
}
