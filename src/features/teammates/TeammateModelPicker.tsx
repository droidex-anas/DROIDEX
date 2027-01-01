import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Placement } from '@floating-ui/react';
import { Models } from '@droidex/icons';
import {
  catalogModel,
  type DroidProfile,
  type ModelInfo,
  type ReasoningEffort,
  type SessionSummary,
  type Teammate,
} from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';
import EffortSlider from '../../components/effortSlider/EffortSlider';
import {
  CARD_SLIDER_STYLE,
  effortSliderLevels,
} from '../../components/effortSlider/effortSliderCard';
import { effortsFor } from '../../components/ModelCatalogList';
import { shortModelName } from '../../components/ModelIcon';
import ModelPicker from '../../components/ModelPicker';
import { Popover } from '../../components/ui/Popover';
import { Row } from '../../components/ui/Row';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { shallowEqual, useStoreApi, useStoreSelector } from '../../hooks/useStore';
import { listModels, refreshProviders } from '../../lib/commands';
import { effortScale } from '../../lib/persistentMode';
import { isReasoningEffort } from '../../lib/reasoningEffort';
import { newChatSettings } from '../../lib/sideChats';
import {
  DROID_PROFILE_LOGINS,
  PROVIDER_LABELS,
  providerDefaultModel,
  providerModelCatalog,
} from '../providers/providerIdentity';

export type Runs = Pick<
  SessionSummary,
  'provider' | 'modelId' | 'reasoningEffort' | 'droidProfile'
>;

/** The model `runs` names, as its harness lists it, and what to call it. */
export function useRunsModel(runs: Runs): { model: ModelInfo | undefined; name: string } {
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const catalog = providerModelCatalog(runs.provider, models, statuses);
  const model = runs.modelId
    ? (catalogModel(catalog, runs.modelId) ?? {
        id: runs.modelId,
        displayName: runs.modelId,
        isCustom: false,
      })
    : providerDefaultModel(runs.provider, catalog, statuses);
  return { model, name: shortModelName(model?.displayName ?? PROVIDER_LABELS[runs.provider]) };
}

const EFFORTS = reasoningEffortSchema.options;

/** The level it had, or the nearest one below that the model runs, so a new model never thinks for more by itself. */
function effortOn(
  model: ModelInfo | undefined,
  had: ReasoningEffort | undefined,
): ReasoningEffort | undefined {
  // Persistent mode goes on for hours, and a teammate works in turns that end.
  if (had === undefined || had === 'persistent') return model?.defaultReasoningEffort;
  if (!model) return had;
  const offered = effortScale(model.supportedReasoningEfforts ?? []);
  const levels = EFFORTS.filter((level) => offered.includes(level));
  return (
    levels.findLast((level) => EFFORTS.indexOf(level) <= EFFORTS.indexOf(had)) ??
    levels.at(0) ??
    model.defaultReasoningEffort
  );
}

/** Droid's main login, or one of its Alt ones. */
type DroidLogin = DroidProfile | 'main';

const loginLabel = (login: DroidLogin) =>
  login === 'main' ? 'Main' : DROID_PROFILE_LOGINS[login].label;

/** What a teammate thinks with: Auto, or a model of any harness you are signed in to. */
export function TeammateModelPicker({
  ai,
  runs,
  open,
  anchorRef,
  placement,
  onPick,
  onClose,
}: {
  ai: Teammate['ai'];
  /** The model the picker opens on. */
  runs: Runs;
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  placement: Placement;
  onPick: (ai: Teammate['ai']) => void;
  onClose: () => void;
}) {
  const { getState } = useStoreApi();
  // The harness whose models are on show: only a model picked there changes anything.
  const [browsed, setBrowsed] = useState<Runs['provider']>();
  const [highlighted, setHighlighted] = useState<string>();
  const [browsedLogin, setBrowsedLogin] = useState<DroidLogin>();
  const sliderRef = useRef<HTMLDivElement>(null);
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const { model } = useRunsModel(runs);
  const auto = ai.use === 'auto';
  const shown = browsed ?? runs.provider;
  const own = shown === runs.provider;
  const logins: DroidLogin[] =
    shown === 'droid'
      ? ['main', ...(statuses.find(({ provider }) => provider === 'droid')?.profiles ?? [])]
      : [];
  const login = browsedLogin ?? (own && runs.droidProfile ? runs.droidProfile : 'main');
  // Droid's own Auto Model would stand under Auto as a second one, and a custom model is the main login's.
  const offered = providerModelCatalog(shown, models, statuses).filter(
    ({ id, isCustom }) => id !== 'auto' && !(isCustom && login !== 'main'),
  );
  const runsHere = model?.isCustom && login !== 'main' ? undefined : model;
  // A model the catalog no longer lists keeps its row, so the list shows what the chip names.
  const listed =
    !own || !runsHere || offered.some(({ id }) => id === runsHere.id)
      ? offered
      : [runsHere, ...offered];

  // It opens on the teammate's own harness, however it was closed.
  if (!open && (browsed ?? highlighted ?? browsedLogin) !== undefined) {
    setBrowsed(undefined);
    setBrowsedLogin(undefined);
    setHighlighted(undefined);
  }

  // Opening the picker is explicit refresh intent, as for a chat's.
  useEffect(() => {
    if (!open) return;
    refreshProviders();
    listModels();
  }, [open]);

  const pick = (modelId: string, effort: ReasoningEffort | undefined, on = login) => {
    onPick({
      use: 'picked',
      harness: shown,
      model: modelId,
      ...(effort ? { effort } : {}),
      ...(shown === 'droid' && on !== 'main' ? { droidProfile: on } : {}),
    });
  };
  const pickModel = (modelId: string) => {
    const from = own ? runs : newChatSettings(shown, getState());
    const next = offered.find(({ id }) => id === modelId);
    onClose();
    // Named even at the model's default, or its harness runs it at a level of its own.
    pick(modelId, effortOn(next, from.reasoningEffort));
  };
  /** The model stays as it is, where the other login has it too. */
  const pickLogin = (next: DroidLogin) => {
    setBrowsedLogin(next);
    if (own && !auto && model && !model.isCustom) pick(model.id, runs.reasoningEffort, next);
  };
  const efforts = own && !auto ? effortsFor(runsHere, runs.reasoningEffort) : [];
  const levels = useMemo(() => effortSliderLevels(efforts), [efforts]);
  const level = runs.reasoningEffort ?? model?.defaultReasoningEffort;

  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      label="Model"
      placement={placement}
    >
      <div className="px-1.5 pt-1.5">
        <Row
          icon={<Models className="size-icon-md" />}
          label="Auto"
          value="Picks a good one for a fair price."
          active={auto}
          aria-pressed={auto}
          className="px-2"
          onClick={() => {
            onClose();
            onPick({ use: 'auto' });
          }}
        />
      </div>
      <ModelPicker
        provider={shown}
        statuses={statuses}
        catalog={listed}
        selectedModelId={highlighted ?? (own && !auto ? model?.id : undefined)}
        onHighlightModel={setHighlighted}
        onSelectModel={pickModel}
        onSelectHarness={(provider) => {
          setBrowsed(provider);
          setBrowsedLogin(undefined);
          setHighlighted(undefined);
        }}
        footer={
          (logins.length > 1 || efforts.length > 1) && (
            <div ref={sliderRef} className="flex flex-col gap-2 px-1 pb-1">
              {logins.length > 1 && (
                <SegmentedControl
                  label="Account"
                  fill
                  value={login}
                  onChange={pickLogin}
                  options={logins.map((one) => ({ value: one, label: loginLabel(one) }))}
                />
              )}
              {model && efforts.length > 1 && (
                <EffortSlider
                  levels={levels}
                  value={level && efforts.includes(level) ? level : efforts[efforts.length - 1]}
                  ultracode={false}
                  onCommit={(value) => {
                    if (isReasoningEffort(value)) pick(model.id, value);
                  }}
                  style={CARD_SLIDER_STYLE}
                  helpAnchor={sliderRef}
                />
              )}
            </div>
          )
        }
      />
    </Popover>
  );
}
