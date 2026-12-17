import { useContext, useEffect, useState, type ReactNode } from 'react';
import { desktopApi } from '../../lib/desktop';
import type { LinkPreview } from '../../lib/desktopContract';
import { prKindLabel } from '../../lib/github';
import { faviconUrl, type LinkPresentation } from '../../lib/linkPresentation';
import { PR_STATE_BADGE } from '../../features/pull-requests/lib/prStateBadge';
import { Badge } from '../ui/Badge';
import { HoverCard, HoverCardFact } from '../ui/HoverCard';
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

const count = new Intl.NumberFormat('en');

function PullRequestCard({
  mark,
  pr,
}: {
  mark: ReactNode;
  pr: Extract<LinkPreview, { kind: 'pull-request' }>;
}) {
  const badge = PR_STATE_BADGE[pr.state];
  return (
    <HoverCard
      icon={mark}
      context={`${pr.repo} #${String(pr.number)}`}
      title={pr.title}
      badge={
        <Badge tone={badge.tone} icon={badge.icon}>
          {prKindLabel(pr.state)}
        </Badge>
      }
      facts={[
        <HoverCardFact key="lines">
          <span style={{ color: 'var(--diff-add-fg)' }}>+{count.format(pr.additions)}</span>{' '}
          <span style={{ color: 'var(--diff-del-fg)' }}>−{count.format(pr.deletions)}</span>
        </HoverCardFact>,
        `${count.format(pr.changedFiles)} ${pr.changedFiles === 1 ? 'file' : 'files'}`,
      ]}
    />
  );
}

// The card a web link shows while hovered or focused: a pull request's own
// facts, the page's picture, title and description when it declares them, or
// else just where it points.
export function LinkPreviewCard({ href, link }: { href: string; link: LinkPresentation }) {
  const preview = useLinkPreview(href);
  const [imageFailed, setImageFailed] = useState(false);
  const mark = <LinkBadge link={link} className="size-icon-sm shrink-0" />;

  if (preview?.kind === 'pull-request') return <PullRequestCard mark={mark} pr={preview} />;
  if (!preview) {
    const url = new URL(href);
    const path = `${url.pathname === '/' ? '' : url.pathname}${url.search}`;
    return (
      <HoverCard
        icon={mark}
        context={
          <>
            <span className="text-primary">{link.host}</span>
            {path}
          </>
        }
      />
    );
  }
  const imageSrc = preview.image && !imageFailed ? faviconUrl({ url: preview.image }) : null;
  return (
    <HoverCard
      media={
        imageSrc ? (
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
        ) : undefined
      }
      icon={mark}
      context={link.host}
      title={preview.title}
      description={preview.description ?? undefined}
    />
  );
}
