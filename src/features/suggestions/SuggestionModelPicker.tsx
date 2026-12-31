import { useEffect, useRef, useState } from 'react';
import {
  ANSWERING_PROVIDERS,
  catalogModel,
  type AnsweringProvider,
  type ModelInfo,
  type PredictionModel,
  type ProviderKind,
  type ProviderStatus,
  type ReasoningEffort,
} from '@droidex/protocol';
import { ChevronDown } from '@droidex/icons';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import ModelPicker from '../../components/ModelPicker';
import { Dropdown } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Popover } from '../../components/ui/Popover';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { listModels, refreshProviders } from '../../lib/commands';
import { capitalize, hasUltraColor, isReasoningEffort } from '../../lib/reasoningEffort';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerModelCatalog,
} from '../providers/providerIdentity';

const canAnswer = (provider: ProviderKind): provider is AnsweringProvider =>
  ANSWERING_PROVIDERS.some((able) => able === provider);

/** Why a harness cannot be asked, if it cannot. */
function whyNot({ provider, version }: ProviderStatus): string | undefined {
  if (!canAnswer(provider)) return 'Cannot answer without tools';
  // It has no way to delete the session a question leaves behind.
  if (provider === 'opencode' && version?.startsWith('1.')) return 'Needs OpenCode 2';
  return undefined;
}

/** What a question asks for when the user chooses no effort, as the sidecar's question files have it. */
function defaultEffortOf(
  provider: AnsweringProvider,
  model: ModelInfo,
): ReasoningEffort | undefined {
  // It is told not to think. Haiku does so all the same, and no level is sent that could be named.
  if (provider === 'claude') return undefined;
  if (provider === 'codex') return 'low';
  const light: ReasoningEffort[] =
    provider === 'droid' ? ['none', 'off', 'minimal', 'low'] : ['low'];
  return (
    light.find((effort) => model.supportedReasoningEfforts?.includes(effort)) ??
    model.defaultReasoningEffort
  );
}

/**
 * The efforts worth choosing between. Codex's `ultra` only adds helpers, and a question has none;
 * its persistent mode is for work that takes hours.
 */
function effortsOf(model: ModelInfo, leftOut?: ReasoningEffort): ReasoningEffort[] {
  const efforts = (model.supportedReasoningEfforts ?? []).filter(
    (effort) => !hasUltraColor(effort) && effort !== leftOut,
  );
  return efforts.length > 1 ? efforts : [];
}

/** Which harness and model is asked, in the picker a chat's model chip opens, and how hard it thinks. */
export function SuggestionModelPicker({
  label,
  chosen,
  disabled,
  leftOutEffort,
  onChoose,
}: {
  label: string;
  chosen: PredictionModel | null;
  disabled: boolean;
  /** One that does not suit what is asked. */
  leftOutEffort?: ReasoningEffort;
  onChoose: (model: PredictionModel | null) => void;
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
  const efforts = picked && !disabled ? effortsOf(picked.model, leftOutEffort) : [];
  const defaultEffort = picked && defaultEffortOf(picked.provider, picked.model);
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
  const choose = (model: PredictionModel | null) => {
    onChoose(model);
    close();
  };

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${picked ? `${PROVIDER_LABELS[picked.provider]}, ` : ''}${name}`}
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
      <Popover open={open} onClose={close} anchorRef={anchor} label={label} placement="bottom-end">
        <ModelPicker
          provider={provider}
          statuses={offered}
          catalog={listed}
          selectedModelId={highlighted ?? (isShown ? picked.model.id : undefined)}
          onHighlightModel={setHighlighted}
          onSelectModel={(modelId) => {
            // Clicking the model already picked keeps its effort.
            choose(isShown && modelId === picked.model.id ? chosen : { provider, modelId });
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
      {chosen && efforts.length > 0 && (
        <Dropdown
          ariaLabel={`${label} reasoning effort`}
          value={chosen.effort ?? ''}
          options={[
            {
              value: '',
              label: defaultEffort ? `Default (${capitalize(defaultEffort)})` : 'Default',
            },
            ...efforts.map((effort) => ({ value: effort, label: capitalize(effort) })),
          ]}
          width="w-36"
          onChange={(value) => {
            const { provider: asked, modelId } = chosen;
            onChoose({
              provider: asked,
              modelId,
              ...(isReasoningEffort(value) && { effort: value }),
            });
          }}
        />
      )}
    </div>
  );
}
