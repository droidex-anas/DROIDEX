import { useEffect, useRef, useState } from 'react';
import { catalogModel, type SessionSummary, type Teammate } from '@droidex/protocol';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import ModelPicker from '../../components/ModelPicker';
import { Chip } from '../../components/ui/Chip';
import { Menu } from '../../components/ui/Menu';
import { Popover } from '../../components/ui/Popover';
import { shallowEqual, useStoreApi, useStoreSelector, type AppState } from '../../hooks/useStore';
import { listModels, refreshProviders } from '../../lib/commands';
import { reasoningAfterModelSwitch } from '../../lib/reasoningEffort';
import { newChatSettings } from '../../lib/sideChats';
import { pushToast } from '../../lib/toast';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerDefaultModel,
  providerModelCatalog,
} from '../providers/providerIdentity';
import { effectiveProvider } from '../providers/providerDraft';
import { saveTeammate } from './client';

type Runs = Pick<SessionSummary, 'provider' | 'modelId' | 'reasoningEffort' | 'droidProfile'>;

/** What its conversation runs on, or will once the first message is sent. */
function runsOn(state: AppState, { ai }: Teammate, chat: SessionSummary | undefined): Runs {
  if (chat) return chat;
  if (ai.use === 'picked')
    return {
      provider: ai.harness,
      modelId: ai.model,
      reasoningEffort: ai.effort,
      droidProfile: ai.droidProfile,
    };
  return newChatSettings(effectiveProvider(state.draftProvider, state.providerStatuses), state);
}

/**
 * The model chip of a teammate's composer, which picks its AI. Another model
 * carries on in the chat it has; another harness opens a new one.
 */
export function TeammateModelChip({
  teammate,
  chat,
  onHarness,
}: {
  teammate: Teammate;
  /** The chat its next message goes to. */
  chat?: SessionSummary;
  /** It now runs on another harness than `chat`. */
  onHarness?: () => void;
}) {
  const { getState } = useStoreApi();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // The harness whose models are on show: only a model picked there changes anything.
  const [browsed, setBrowsed] = useState<Runs['provider']>();
  const [highlighted, setHighlighted] = useState<string>();
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const runs = useStoreSelector((state) => runsOn(state, teammate, chat), shallowEqual);
  const catalog = providerModelCatalog(runs.provider, models, statuses);
  const model = runs.modelId
    ? (catalogModel(catalog, runs.modelId) ?? {
        id: runs.modelId,
        displayName: runs.modelId,
        isCustom: false,
      })
    : providerDefaultModel(runs.provider, catalog, statuses);
  const unsettled = !chat && teammate.ai.use === 'other';
  const name = unsettled
    ? 'Another agent'
    : shortModelName(model?.displayName ?? PROVIDER_LABELS[runs.provider]);
  const shown = browsed ?? runs.provider;
  const offered = providerModelCatalog(shown, models, statuses);
  // A model the catalog no longer lists keeps its row, so the list shows what the chip names.
  const listed =
    shown !== runs.provider || !model || offered.some(({ id }) => id === model.id)
      ? offered
      : [model, ...offered];

  // Opening the picker is explicit refresh intent, as for a chat's.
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
  const pick = async (modelId: string) => {
    const from = shown === runs.provider ? runs : newChatSettings(shown, getState());
    const effort = reasoningAfterModelSwitch(
      offered.find(({ id }) => id === modelId),
      from.reasoningEffort,
    );
    close();
    try {
      await saveTeammate({
        ...teammate,
        ai: {
          use: 'picked',
          harness: shown,
          model: modelId,
          ...(effort ? { effort } : {}),
          ...(shown === runs.provider && runs.droidProfile
            ? { droidProfile: runs.droidProfile }
            : {}),
        },
      });
      if (shown !== runs.provider) onHarness?.();
    } catch (failure) {
      pushToast(failure instanceof Error ? failure.message : String(failure), 'error');
    }
  };

  return (
    <>
      <Chip
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Model: ${name}`}
        icon={
          unsettled ? undefined : <ModelIcon provider={PROVIDER_MARKS[runs.provider]} size={14} />
        }
        className="max-w-52"
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        <span className="truncate text-primary">{name}</span>
      </Chip>
      <Popover open={open} onClose={close} anchorRef={anchor} label="Model" placement="top-end">
        <ModelPicker
          provider={shown}
          statuses={statuses}
          catalog={listed}
          selectedModelId={
            highlighted ?? (shown === runs.provider && !unsettled ? model?.id : undefined)
          }
          onHighlightModel={setHighlighted}
          onSelectModel={(modelId) => void pick(modelId)}
          onSelectHarness={(provider) => {
            setBrowsed(provider);
            setHighlighted(undefined);
          }}
          footer={
            <Menu.Note>
              {chat && shown !== runs.provider
                ? `Pick a model to go on with ${teammate.name} in ${PROVIDER_LABELS[shown]}, in a new chat below this one.`
                : `${teammate.name}’s jobs run on it, too.`}
            </Menu.Note>
          }
        />
      </Popover>
    </>
  );
}
