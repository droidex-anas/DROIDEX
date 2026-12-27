import { LinkBadge } from '../../../components/transcript/LinkBadge';

/** The service's own icon, or a globe where it has none. */
export function ConnectorMark({
  host,
  className = 'size-icon-md shrink-0',
}: {
  host: string | undefined;
  className?: string;
}) {
  return (
    <LinkBadge
      key={host}
      link={{ label: null, host: host ?? '', isGitHub: host === 'github.com' }}
      className={className}
    />
  );
}
