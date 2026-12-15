import { PROVIDER_KINDS, type ProviderKind, type ProviderStatus } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { harnessChoice, PROVIDER_MARKS } from './providerIdentity';

// The chosen harness names itself in the row, where a short name fits.
const SHORT_LABELS: Record<ProviderKind, string> = {
  droid: 'Droid',
  claude: 'Claude',
  codex: 'Codex',
  devin: 'Devin',
  opencode: 'OpenCode',
};

/**
 * The harness row of the model pickers: one mark per harness on one line, the
 * chosen one with its name. A harness that cannot run yet is dimmed and says
 * why on hover.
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
  return (
    <SegmentedControl
      label="Harness"
      fill
      nameChosen
      value={provider}
      onChange={onSelect}
      options={PROVIDER_KINDS.map((kind) => ({
        value: kind,
        text: SHORT_LABELS[kind],
        mark: <ModelIcon provider={PROVIDER_MARKS[kind]} size={14} />,
        ...harnessChoice(kind, statuses),
      }))}
    />
  );
}
