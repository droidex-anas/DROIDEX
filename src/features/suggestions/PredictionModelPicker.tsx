import { useEffect, useRef, useState } from 'react';
import {
  ANSWERING_PROVIDERS,
  catalogModel,
  type AnsweringProvider,
  type PredictionModel,
  type ProviderKind,
  type ProviderStatus,
} from '@droidex/protocol';
import { ChevronDown } from '@droidex/icons';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import ModelPicker from '../../components/ModelPicker';
import { Button } from '../../components/ui/Button';
import { Popover } from '../../components/ui/Popover';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { configureSuggestions, listModels, refreshProviders } from '../../lib/commands';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerModelCatalog,
} from '../providers/providerIdentity';

const canAnswer = (provider: ProviderKind): provider is AnsweringProvider =>
  ANSWERING_PROVIDERS.some((able) => able === provider);

/** Why a harness cannot be asked for predictions, if it cannot. */
function whyNot({ provider, version }: ProviderStatus): string | undefined {
  if (!canAnswer(provider)) return 'Cannot answer without tools';
  // It has no way to delete the session a question leaves behind.
  if (provider === 'opencode' && version?.startsWith('1.')) return 'Predictions need OpenCode 2';
  return undefined;
}

/** Which harness and model predicts, in the picker a chat's model chip opens. */
export function PredictionModelPicker({
  chosen,
  disabled,
}: {
  chosen: PredictionModel | null;
  disabled: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Looking through a harness or moving along its models chooses nothing yet.
  const [browsed, setBrowsed] = useState<AnsweringProvider>();
  const [highlighted, setHighlighted] = useState<string>();
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const offered = statuses.map((status): ProviderStatus => {
    const message = whyNot(status);
    return message ? { ...status, readiness: 'unsupported', message } : status;
  });
  const catalogOf = (provider: ProviderKind) => providerModelCatalog(provider, models, offered);
  const firstReady = ANSWERING_PROVIDERS.find((provider) => catalogOf(provider).length > 0);
  const provider = browsed ?? chosen?.provider ?? firstReady ?? 'claude';
  const picked = chosen && {
    provider: chosen.provider,
    model: catalogModel(catalogOf(chosen.provider), chosen.modelId) ?? {
      id: chosen.modelId,
      displayName: chosen.modelId,
      isCustom: false,
    },
  };
  const isShown = picked?.provider === provider;
  const catalog = catalogOf(provider);
  // A model its harness no longer lists is still the one being asked.
  const listed =
    isShown && !catalog.some(({ id }) => id === picked.model.id)
      ? [picked.model, ...catalog]
      : catalog;
  const name = picked ? shortModelName(picked.model.displayName) : 'Automatic';

  useEffect(() => {
    if (!open) return;
    refreshProviders();
    listModels();
  }, [open]);

  const close = () => {
    setOpen(false);
    setBrowsed(undefined);
    setHighlighted(undefined);
  };
  const choose = (predictionModel: PredictionModel | null) => {
    configureSuggestions({ predictionModel });
    close();
  };

  return (
    <>
      <Button
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Prediction model: ${picked ? `${PROVIDER_LABELS[picked.provider]}, ` : ''}${name}`}
        disabled={disabled}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        <span className="flex items-center gap-2">
          {picked && <ModelIcon provider={PROVIDER_MARKS[picked.provider]} size={14} />}
          <span className="max-w-36 truncate">{name}</span>
          <ChevronDown aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
        </span>
      </Button>
      <Popover
        open={open}
        onClose={close}
        anchorRef={anchor}
        label="Prediction model"
        placement="bottom-end"
      >
        <ModelPicker
          provider={provider}
          statuses={offered}
          catalog={listed}
          selectedModelId={highlighted ?? (isShown ? picked.model.id : undefined)}
          onHighlightModel={setHighlighted}
          onSelectModel={(modelId) => {
            choose({ provider, modelId });
          }}
          onSelectHarness={(next) => {
            if (canAnswer(next)) setBrowsed(next);
            setHighlighted(undefined);
          }}
          footer={
            <Button
              variant="ghost"
              size="sm"
              disabled={!chosen}
              onClick={() => {
                choose(null);
              }}
            >
              Use Automatic
            </Button>
          }
        />
      </Popover>
    </>
  );
}
