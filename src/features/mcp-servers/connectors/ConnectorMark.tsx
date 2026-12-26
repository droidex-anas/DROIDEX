import { LinkBadge } from '../../../components/transcript/LinkBadge';

/** The service's own icon, or a globe where it has none. */
export function ConnectorMark({ host }: { host: string }) {
  return (
    <LinkBadge
      link={{ label: null, host, isGitHub: host === 'github.com' }}
      className="size-icon-md shrink-0"
    />
  );
}
