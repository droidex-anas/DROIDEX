import { TranscriptImage } from '../media/TranscriptImage';
import { Markdown } from '../Markdown';
import { describeLink } from '../../lib/linkPresentation';
import { looksLikeHtml, webSourceName, type WebSearchResult } from '../../lib/webToolResults';
import { ProseFileLinks } from './ProseFileLink';
import { LinkBadge, RemoteLinkIconsContext } from './LinkBadge';
import { httpHref, linkify, openLink } from './primitives';
import { FailureMessage, ToolOutput, ToolPanel } from './row';

/* What an opened web search or page fetch shows. Loaded on first expand. */

/* ── Shared source-row chrome for web search results + fetched pages ── */
function WebSourceRow({
  title,
  snippet,
  url,
  emphasize = false,
}: {
  title: string;
  snippet?: React.ReactNode;
  url: string;
  emphasize?: boolean;
}) {
  const href = httpHref(url);
  const link = href ? describeLink(href) : null;
  return (
    <a
      {...(href
        ? {
            href,
            onClick: (e: React.MouseEvent) => {
              openLink(e, href);
            },
          }
        : {})}
      className={`block rounded-md px-3.5 py-2 transition-colors hover:bg-elevated/60 focus-visible:bg-elevated/60 focus-visible:outline-none ${
        emphasize ? 'bg-elevated/40' : ''
      }`}
    >
      <div className="truncate text-body-strong text-primary">{title}</div>
      {snippet && <div className="mt-0.5 line-clamp-2 text-body text-muted">{snippet}</div>}
      {url && (
        <div className="mt-1.5 flex items-center text-caption text-secondary">
          {link && <LinkBadge key={link.host} link={link} />}
          <span className="truncate">{webSourceName(url)}</span>
        </div>
      )}
    </a>
  );
}

function WebResultImages({ images }: { images: string[] }) {
  if (images.length === 0) return null;
  return (
    <div className="mt-2 first:mt-0">
      {images.map((image, index) => (
        // One result can carry the same picture twice.
        <TranscriptImage key={`${String(index)}-${image}`} reference={image} />
      ))}
    </div>
  );
}

export function WebSearchBody({
  results,
  raw,
  images,
  error,
}: {
  results: WebSearchResult[];
  raw: string;
  images: string[];
  error: boolean;
}) {
  if (error)
    return (
      <>
        <FailureMessage text={raw} />
        <WebResultImages images={images} />
      </>
    );
  return (
    <>
      {results.length > 0 ? (
        <div className="space-y-1">
          {results.map((r, i) => (
            <WebSourceRow
              key={`${r.url}-${String(i)}`}
              title={r.title}
              snippet={r.snippet}
              url={r.url}
              emphasize={i === 0}
            />
          ))}
        </div>
      ) : (
        raw && (
          <ToolPanel tone="recessed">
            <ToolOutput tone="faint">{linkify(raw)}</ToolOutput>
          </ToolPanel>
        )
      )}
      <WebResultImages images={images} />
    </>
  );
}

function fetchSnippet(body: string): string {
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 280);
}

export function WebFetchBody({
  error,
  body,
  url,
  title,
  images = [],
}: {
  error: boolean;
  body: string;
  url: string;
  title: string;
  images?: string[];
}) {
  const hasBody = body.length > 0;
  if (error) {
    return (
      <>
        <FailureMessage text={hasBody ? body : "The page didn't load."} />
        <WebResultImages images={images} />
      </>
    );
  }
  if (!hasBody && url.length === 0) return <WebResultImages images={images} />;
  const snippet = fetchSnippet(body);
  const showBody = body.length > 280;
  // A short body renders only as the snippet (no FetchBodyContent below), so
  // linkify it to keep its URLs clickable. It must sit next to the source row,
  // never inside it: the row is itself an anchor, and nested anchors are
  // invalid HTML whose clicks would open both links. A long body keeps the
  // plain-text preview in the row since the full body renders below.
  const rowSnippet = showBody && snippet.length > 0 ? snippet : undefined;
  const snippetNode =
    !showBody && snippet.length > 0 ? (
      <div className="line-clamp-2 px-3.5 text-body text-muted">{linkify(snippet)}</div>
    ) : null;
  return (
    <>
      <div className="space-y-1">
        <WebSourceRow title={title} snippet={rowSnippet} url={url} emphasize />
        {showBody ? <FetchBodyContent body={body} /> : snippetNode}
      </div>
      <WebResultImages images={images} />
    </>
  );
}

/* ── Long fetch body: rendered markdown, with a mono fallback for raw HTML ── */
function FetchBodyContent({ body }: { body: string }) {
  // Raw HTML dumps stay mono — they render poorly as markdown.
  if (looksLikeHtml(body)) {
    return (
      <ToolPanel tone="quiet">
        <ToolOutput>{linkify(body)}</ToolOutput>
      </ToolPanel>
    );
  }
  return (
    <ToolPanel tone="quiet">
      <div className="max-h-96 overflow-auto">
        {/* Fetched pages are untrusted: diagrams must stay off so an ```svg fence
            in the body can never reach SvgCodeBlock's dangerouslySetInnerHTML, and
            a `src/app.ts` in the page must not become a control for a local file, and
            a link in it never asks the host it names for an icon or a preview. */}
        <RemoteLinkIconsContext.Provider value={false}>
          <ProseFileLinks>
            <Markdown allowGeneratedContent={false} allowImages={false}>
              {body}
            </Markdown>
          </ProseFileLinks>
        </RemoteLinkIconsContext.Provider>
      </div>
    </ToolPanel>
  );
}
