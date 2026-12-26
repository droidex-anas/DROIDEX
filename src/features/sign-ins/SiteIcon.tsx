import { Globe } from '@droidex/icons';
import { LinkBadge } from '../../components/transcript/LinkBadge';
import { describeLink } from '../../lib/linkPresentation';

/** A site's own icon, at the size of a row's. */
export function SiteIcon({ site }: { site: string }) {
  const link = describeLink(`https://${site}`);
  return link ? (
    <LinkBadge link={link} className="size-icon-md shrink-0" />
  ) : (
    <Globe className="size-icon-md shrink-0 text-muted" aria-hidden />
  );
}
