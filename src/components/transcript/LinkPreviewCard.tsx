import { useEffect, useState, type ReactNode } from 'react';
import { desktopApi } from '../../lib/desktop';
import type { LinkPreview } from '../../lib/desktopContract';
import { faviconUrl, type LinkPresentation } from '../../lib/linkPresentation';
import { LinkBadge } from './LinkBadge';

// Answers already given this session, a page with nothing to show included, so
// hovering a link again shows its card at once instead of asking again.
const answered = new Map<string, LinkPreview | null>();
const ANSWERS_KEPT = 256;

function remember(href: string, preview: LinkPreview | null) {
  answered.set(href, preview);
  if (answered.size > ANSWERS_KEPT) answered.delete(answered.keys().next().value ?? '');
}

// Asked only once the card shows, so a link the pointer merely crosses is never
// fetched. Without the desktop app there is nowhere to ask, and the card stays
// compact.
function useLinkPreview(href: string): LinkPreview | null {
  const [preview, setPreview] = useState(() => answered.get(href) ?? null);
  useEffect(() => {
    const api = desktopApi();
    if (!api || answered.has(href)) return;
    let current = true;
    api.linkPreview(href).then(
      (found) => {
        remember(href, found);
        if (current) setPreview(found);
      },
      (error: unknown) => {
        console.warn('Could not load the link preview', error);
      },
    );
    return () => {
      current = false;
    };
  }, [href]);
  return preview;
}

function SiteLine({ link, children }: { link: LinkPresentation; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-label text-muted">
      <LinkBadge link={link} className="size-icon-sm shrink-0" />
      <span className="truncate">{children}</span>
    </div>
  );
}

// The card a web link shows while hovered or focused: the page's picture,
// title and description when it declares them, or else just where it points.
export function LinkPreviewCard({ href, link }: { href: string; link: LinkPresentation }) {
  const preview = useLinkPreview(href);
  const [imageFailed, setImageFailed] = useState(false);

  if (!preview) {
    const url = new URL(href);
    const path = `${url.pathname === '/' ? '' : url.pathname}${url.search}`;
    return (
      <div className="px-3 py-2">
        <SiteLine link={link}>
          <span className="text-primary">{link.host}</span>
          {path}
        </SiteLine>
      </div>
    );
  }
  const imageSrc = preview.image && !imageFailed ? faviconUrl({ url: preview.image }) : null;
  return (
    <div className="w-80">
      {imageSrc ? (
        <img
          src={imageSrc}
          alt=""
          decoding="async"
          draggable={false}
          className="aspect-video w-full bg-elevated object-cover"
          onError={() => {
            setImageFailed(true);
          }}
        />
      ) : null}
      <div className="flex flex-col gap-1 p-3">
        <SiteLine link={link}>{link.host}</SiteLine>
        <p className="line-clamp-2 text-body-strong text-primary">{preview.title}</p>
        {preview.description ? (
          <p className="line-clamp-2 text-body text-secondary">{preview.description}</p>
        ) : null}
      </div>
    </div>
  );
}
