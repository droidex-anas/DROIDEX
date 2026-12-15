import { useContext, useEffect, useState, type ReactNode } from 'react';
import { desktopApi } from '../../lib/desktop';
import type { LinkPreview } from '../../lib/desktopContract';
import { prKindLabel } from '../../lib/github';
import { faviconUrl, type LinkPresentation } from '../../lib/linkPresentation';
import { PR_STATE_BADGE } from '../../features/pull-requests/lib/prStateBadge';
import { Badge } from '../ui/Badge';
import { LinkBadge, RemoteLinkIconsContext } from './LinkBadge';

// Asked only once the card shows, so a link the pointer merely crosses is never
// fetched; the main process keeps the answers for the session. Without the
// desktop app there is nowhere to ask, and the card stays compact.
function useLinkPreview(href: string): LinkPreview | null {
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const remote = useContext(RemoteLinkIconsContext);
  useEffect(() => {
    const api = desktopApi();
    if (!api || !remote) return;
    let current = true;
    api.linkPreview(href).then(
      (found) => {
        if (current) setPreview(found);
      },
      (error: unknown) => {
        console.warn('Could not load the link preview', error);
      },
    );
    return () => {
      current = false;
    };
  }, [href, remote]);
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

const count = new Intl.NumberFormat('en');

function PullRequestCard({
  link,
  pr,
}: {
  link: LinkPresentation;
  pr: Extract<LinkPreview, { kind: 'pull-request' }>;
}) {
  const badge = PR_STATE_BADGE[pr.state];
  return (
    <div className="flex w-80 flex-col gap-1.5 p-3">
      <SiteLine link={link}>
        {pr.repo} #{pr.number}
      </SiteLine>
      <p className="line-clamp-2 text-body-strong text-primary">{pr.title}</p>
      <div className="flex min-w-0 items-center gap-2">
        <Badge tone={badge.tone} icon={badge.icon}>
          {prKindLabel(pr.state)}
        </Badge>
        <span className="truncate text-caption text-muted tabular-nums">
          <span style={{ color: 'var(--diff-add-fg)' }}>+{count.format(pr.additions)}</span>{' '}
          <span style={{ color: 'var(--diff-del-fg)' }}>−{count.format(pr.deletions)}</span>
          {` · ${count.format(pr.changedFiles)} ${pr.changedFiles === 1 ? 'file' : 'files'}`}
        </span>
      </div>
    </div>
  );
}

// The card a web link shows while hovered or focused: a pull request's own
// facts, the page's picture, title and description when it declares them, or
// else just where it points.
export function LinkPreviewCard({ href, link }: { href: string; link: LinkPresentation }) {
  const preview = useLinkPreview(href);
  const [imageFailed, setImageFailed] = useState(false);

  if (preview?.kind === 'pull-request') return <PullRequestCard link={link} pr={preview} />;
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
