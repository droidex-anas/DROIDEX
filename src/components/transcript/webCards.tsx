import { lazy, useMemo, useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { stripAnsi, toolArgString, toolArgStringArray } from '../../lib/tools';
import {
  parseWebSearch,
  parseWebFetch,
  formatCharCount,
  webSourceName,
} from '../../lib/webToolResults';
import { LazyBoundary } from '../ui/LazyBoundary';
import { Caret, ChatSkeleton, InterruptedTag } from './primitives';
import {
  FailedMark,
  FailureMessage,
  RowBody,
  RowEnd,
  RowLine,
  RowObject,
  RowToggle,
  RowVerb,
} from './row';
import { Badge } from '../ui/Badge';

// The result cards and page bodies load when a row first opens.
const WebSearchBody = lazy(() =>
  import('./webCardBodies').then((module) => ({ default: module.WebSearchBody })),
);
const WebFetchBody = lazy(() =>
  import('./webCardBodies').then((module) => ({ default: module.WebFetchBody })),
);

function LazyWebBody({ children }: { children: React.ReactNode }) {
  return (
    <LazyBoundary
      loading={<ChatSkeleton />}
      error={<FailureMessage text="The results didn't load. Reload the window to try again." />}
    >
      {children}
    </LazyBoundary>
  );
}

export function fetchSizeBadge(chars: number, truncatedChars: number | null): string | null {
  // The sentinel counts the omitted characters, so include them: the badge
  // reflects the full fetched page size, not just the kept prefix.
  if (truncatedChars != null) return `${formatCharCount(chars + truncatedChars)}+`;
  if (chars > 0) return formatCharCount(chars);
  return null;
}

/* ── In-flight web tool row: shimmer label while the call has no result yet ── */
function WebToolRunningRow({ label, detail }: { label: string; detail?: string }) {
  return (
    <RowLine>
      <RowVerb live>{label}</RowVerb>
      {detail ? <RowObject>{detail}</RowObject> : null}
    </RowLine>
  );
}

function WebSearchRunningRow({ isX, query }: { isX: boolean; query: string }) {
  return (
    <WebToolRunningRow
      label={isX ? 'Searching X…' : 'Searching web…'}
      detail={query.length > 0 ? query : undefined}
    />
  );
}

/* ── Web search: a collapsible search row that expands into readable result
   cards (title, snippet, source) instead of a raw text dump. Stays collapsed
   by default — the header (query + result count) is enough until expanded. ── */
export function WebSearchCard({
  event,
  output,
  error = false,
  interrupted = false,
  running = false,
  images = [],
  forceOpen = false,
}: {
  event: TranscriptEvent;
  output?: string;
  /** The pictures the tool answered with, as saved files, shown in its body. */
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
}) {
  const query = toolArgString(event.toolArgs, 'query') ?? '';
  const { results, count } = useMemo(() => parseWebSearch(output ?? ''), [output]);
  const total = count ?? results.length;
  const raw = useMemo(() => (output ? stripAnsi(output).trim() : ''), [output]);
  const [open, setOpen] = useState(false);
  const expanded = open || forceOpen;
  const isX = toolArgStringArray(event.toolArgs, 'includeDomains').some((d) =>
    /(^|\.)(x|twitter)\.com$/i.test(d),
  );
  if (running) return <WebSearchRunningRow isX={isX} query={query} />;
  const trailing = fetchTrailing(error, interrupted, total > 0 ? String(total) : null);
  const searched = isX ? 'Searched X' : 'Searched web';
  const failed = isX ? "Couldn't search X" : "Couldn't search the web";

  return (
    <div>
      <RowToggle
        open={expanded}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {error && <FailedMark />}
        <RowVerb failed={error}>{error ? failed : searched}</RowVerb>
        {query ? <RowObject>{query}</RowObject> : null}
        <Caret open={expanded} />
        {trailing}
      </RowToggle>
      <RowBody open={expanded} scroll>
        {expanded && (
          <LazyWebBody>
            <WebSearchBody results={results} raw={raw} images={images} error={error} />
          </LazyWebBody>
        )}
      </RowBody>
    </div>
  );
}

function fetchTrailing(
  error: boolean,
  interrupted: boolean,
  badge: string | null,
): React.ReactNode {
  if (interrupted) return <InterruptedTag />;
  if (error) return null;
  if (badge)
    return (
      <RowEnd>
        <Badge className="tabular-nums">{badge}</Badge>
      </RowEnd>
    );
  return null;
}

/* ── Page fetch: same card language as web search (favicon, source, title,
   readable body) so expanded tool groups never dump raw mono fetch text.
   Stays collapsed by default — header alone is enough until the user expands. ── */
export function WebFetchCard({
  event,
  output,
  error = false,
  interrupted = false,
  running = false,
  images = [],
  forceOpen = false,
}: {
  event: TranscriptEvent;
  output?: string;
  /** The pictures the tool answered with, as saved files, shown in its body. */
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
}) {
  const urlArg =
    toolArgString(event.toolArgs, 'url') ??
    toolArgString(event.toolArgs, 'uri') ??
    toolArgString(event.toolArgs, 'href') ??
    '';
  const page = useMemo(
    () => parseWebFetch(output ?? '', urlArg.length > 0 ? urlArg : undefined),
    [output, urlArg],
  );
  const url = page.url ?? urlArg;
  const [open, setOpen] = useState(false);
  const expanded = open || forceOpen;
  // A failure's words are the error, never a page: a one-line error would
  // otherwise parse as the page's title.
  const pageTitle = error ? undefined : page.title;
  const displayTitle = pageTitle ?? (url.length > 0 ? webSourceName(url) : 'Page');
  const badge = fetchSizeBadge(page.chars, page.truncatedChars);
  const trailing = fetchTrailing(error, interrupted, badge);

  if (running)
    return <WebToolRunningRow label="Fetching…" detail={url.length > 0 ? url : undefined} />;

  return (
    <div>
      <RowToggle
        open={expanded}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {error && <FailedMark />}
        <RowVerb failed={error}>{error ? "Couldn't fetch" : 'Fetched'}</RowVerb>
        <RowObject>{url.length > 0 ? url : displayTitle}</RowObject>
        <Caret open={expanded} />
        {trailing}
      </RowToggle>
      <RowBody open={expanded} scroll>
        {expanded && (
          <LazyWebBody>
            <WebFetchBody
              error={error}
              body={error ? stripAnsi(output ?? '').trim() : page.body}
              url={url}
              title={displayTitle}
              images={images}
            />
          </LazyWebBody>
        )}
      </RowBody>
    </div>
  );
}
