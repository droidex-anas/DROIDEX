import type { ProviderKind } from '@droidex/protocol';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { Select } from '../../components/ui/Select';
import HarnessSegments from '../providers/HarnessSegments';
import { providerDefaultModel, providerModelCatalog } from '../providers/providerIdentity';
import type { ProjectLeadChoice } from './projectCommands';

const DEFAULT_MODEL = '';

/** The lead's harness and model, as a new Project and its settings pick them. */
export function LeadPicker({
  value,
  onChange,
}: {
  value: ProjectLeadChoice;
  onChange: (lead: ProjectLeadChoice) => void;
}) {
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const catalog = providerModelCatalog(value.provider, models, statuses);
  const fallback = providerDefaultModel(value.provider, catalog, statuses);
  const options = [
    {
      value: DEFAULT_MODEL,
      label: fallback ? `Default (${fallback.displayName})` : 'Harness default',
    },
    ...catalog.map((model) => ({ value: model.id, label: model.displayName })),
  ];
  // A model the catalog no longer lists still shows, so the field never lies.
  if (value.modelId && !catalog.some((model) => model.id === value.modelId))
    options.push({ value: value.modelId, label: value.modelId });

  return (
    <div className="flex flex-col gap-1.5">
      <span className="select-none text-label text-secondary">Lead</span>
      <HarnessSegments
        provider={value.provider}
        statuses={statuses}
        onSelect={(provider: ProviderKind) => {
          onChange({ provider });
        }}
      />
      <Select
        label="Lead model"
        value={value.modelId ?? DEFAULT_MODEL}
        options={options}
        placement="bottom-start"
        className="w-full"
        onChange={(modelId) => {
          onChange(modelId ? { provider: value.provider, modelId } : { provider: value.provider });
        }}
      />
    </div>
  );
}
