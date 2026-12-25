import {
  HARNESSES,
  PROVIDER_KINDS,
  type ProviderKind,
  type ProviderStatus,
} from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { harnessChoice, PROVIDER_MARKS } from './providerIdentity';

/**
 * The harness row of the model pickers: one mark per harness on one line, the
 * chosen one with its name. A harness that cannot run yet is dimmed and says
 * why on hover.
 */
export default function HarnessSegments({
  provider,
  statuses,
  harnesses = PROVIDER_KINDS,
  onSelect,
}: {
  provider: ProviderKind;
  statuses: ProviderStatus[];
  /** The ones to offer, when the work rules some out. */
  harnesses?: readonly ProviderKind[] | undefined;
  onSelect: (kind: ProviderKind) => void;
}) {
  return (
    <SegmentedControl
      label="Harness"
      fill
      nameChosen
      value={provider}
      onChange={onSelect}
      options={harnesses.map((kind) => ({
        value: kind,
        text: HARNESSES[kind].shortName,
        mark: <ModelIcon provider={PROVIDER_MARKS[kind]} size={14} />,
        ...harnessChoice(kind, statuses),
      }))}
    />
  );
}
