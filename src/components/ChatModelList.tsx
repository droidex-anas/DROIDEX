import type { ModelInfo, ProviderKind } from '@droidex/protocol';
import { PROVIDER_MARKS } from '../features/providers/providerIdentity';
import {
  ModelIcon,
  DroidProxyMark,
  isDroidProxyModel,
  resolveModelProvider,
  shortModelName,
} from './ModelIcon';
import { modelRowState } from './ModelCatalogList';
import VirtualModelListbox from './VirtualModelListbox';

/** The chat model picker's list: the virtualized, filtered catalog. */
export default function ChatModelList({
  models,
  unlistedReason,
  provider,
  selectedModelId,
  defaultModelId,
  query,
  onSelectModel,
}: {
  models: ModelInfo[];
  /** Why the harness has no models to list, when it has none. */
  unlistedReason: string | undefined;
  /** The harness these rows belong to, for a model with no recognizable maker. */
  provider: ProviderKind;
  selectedModelId: string | undefined;
  /** The model the harness runs when nothing is picked. */
  defaultModelId: string | undefined;
  query: string;
  onSelectModel: (modelId: string) => void;
}) {
  return (
    <VirtualModelListbox
      models={models}
      unlistedReason={unlistedReason}
      selectedModelId={selectedModelId}
      query={query}
      renderRow={(model, selected) => (
        <ModelRow
          model={model}
          provider={provider}
          selected={selected}
          isDefault={model.id === defaultModelId}
          onSelect={() => {
            onSelectModel(model.id);
          }}
        />
      )}
    />
  );
}

function ModelRow({
  model,
  provider,
  selected,
  isDefault,
  onSelect,
}: {
  model: ModelInfo;
  provider: ProviderKind;
  selected: boolean;
  isDefault: boolean;
  onSelect: () => void;
}) {
  const { unavailableReason } = model;
  return (
    <div
      role="option"
      tabIndex={selected ? 0 : -1}
      aria-selected={selected}
      aria-disabled={unavailableReason !== undefined}
      // A click must not focus the row: the popover walks models from a window
      // keydown, and a focusing click would draw the focus ring on the first arrow.
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      onClick={() => {
        if (!unavailableReason) onSelect();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (!unavailableReason) onSelect();
      }}
      title={unavailableReason ?? model.displayName}
      className={`flex h-control-md items-center gap-2.5 rounded-md px-2 select-none focus-visible:-outline-offset-2 ${modelRowState(model, selected)}`}
    >
      <span
        className={`flex h-4 w-4 shrink-0 items-center justify-center ${selected ? '' : 'opacity-70'}`}
      >
        <ModelIcon
          provider={resolveModelProvider(model, undefined, PROVIDER_MARKS[provider])}
          size={16}
        />
      </span>
      {isDroidProxyModel(model) && (
        <span className="shrink-0 flex items-center">
          <DroidProxyMark size={13} />
        </span>
      )}
      <span
        className={`min-w-0 flex-1 truncate text-body-strong ${
          selected ? 'text-primary' : 'text-secondary'
        }`}
      >
        {shortModelName(model.displayName)}
      </span>
      {isDefault && (
        <span className={`shrink-0 text-caption ${selected ? 'text-secondary' : 'text-muted'}`}>
          Default
        </span>
      )}
    </div>
  );
}
