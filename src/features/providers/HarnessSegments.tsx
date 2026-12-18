import {
  PROVIDERS,
  PROVIDER_KINDS,
  type ProviderKind,
  type ProviderStatus,
} from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { harnessChoice, providerEnabled, PROVIDER_MARKS } from './providerIdentity';
import { useEnabledAgents } from './useEnabledAgents';

/**
 * The harness row of the model pickers: one mark per enabled harness on one
 * line, the chosen one with its name. A harness that cannot run yet is dimmed
 * and says why on hover.
 */
export default function HarnessSegments({
  provider,
  statuses,
  onSelect,
}: {
  provider: ProviderKind;
  statuses: ProviderStatus[];
  onSelect: (kind: ProviderKind) => void;
}) {
  const enabledAgents = useEnabledAgents();
  return (
    <SegmentedControl
      label="Harness"
      fill
      nameChosen
      reselectable
      value={provider}
      onChange={onSelect}
      options={PROVIDER_KINDS.filter((kind) => providerEnabled(kind, enabledAgents)).map(
        (kind) => ({
          value: kind,
          text: PROVIDERS[kind].shortLabel,
          mark: <ModelIcon provider={PROVIDER_MARKS[kind]} size={14} />,
          ...harnessChoice(kind, statuses),
        }),
      )}
    />
  );
}
