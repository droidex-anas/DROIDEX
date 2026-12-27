import { PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import type { ProviderKind } from '@droidex/protocol';
import { ModelIcon } from '../ModelIcon';

export function AgentTile({ agent }: { agent: ProviderKind }) {
  return (
    <span className="ob-tile" aria-hidden="true">
      <ModelIcon provider={PROVIDER_MARKS[agent]} size={18} />
    </span>
  );
}
