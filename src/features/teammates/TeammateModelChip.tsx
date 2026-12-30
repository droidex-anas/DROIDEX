import { useRef, useState } from 'react';
import type { SessionSummary, Teammate } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { Chip } from '../../components/ui/Chip';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { newChatSettings } from '../../lib/sideChats';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { effectiveProvider } from '../providers/providerDraft';
import { changeTeammate } from './client';
import { TeammateModelPicker, useRunsModel, type Runs } from './TeammateModelPicker';

/** What a teammate's settings name, or for Auto its choice, and until that is known your own. */
export function runsOn(state: AppState, ai: Teammate['ai'], choice?: Runs): Runs {
  if (ai.use === 'picked')
    return {
      provider: ai.harness,
      modelId: ai.model,
      reasoningEffort: ai.effort,
      droidProfile: ai.droidProfile,
    };
  return (
    choice ?? newChatSettings(effectiveProvider(state.draftProvider, state.providerStatuses), state)
  );
}

/**
 * The model chip of a teammate's composer, which picks its model and level. Another one
 * carries on in the chat it has; another harness opens a new one.
 */
export function TeammateModelChip({
  teammate,
  chat,
  choice,
}: {
  teammate: Teammate;
  /** The chat its next message goes to. */
  chat: SessionSummary | undefined;
  /** What Auto would open that chat with. */
  choice: Runs | undefined;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const runs = useStoreSelector(
    (state) => chat ?? runsOn(state, teammate.ai, choice),
    shallowEqual,
  );
  const model = useRunsModel(runs);
  const unsettled = !chat && !choice && teammate.ai.use === 'auto';
  const name = unsettled ? 'Auto' : model.name;
  const effort = unsettled
    ? undefined
    : (runs.reasoningEffort ?? model.model?.defaultReasoningEffort);

  return (
    <>
      <Chip
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Model: ${name}${effort ? `, reasoning ${effort}` : ''}`}
        icon={
          unsettled ? undefined : <ModelIcon provider={PROVIDER_MARKS[runs.provider]} size={14} />
        }
        className="max-w-52"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="truncate text-primary">{name}</span>
        {effort && <span className="shrink-0 capitalize text-muted">{effort}</span>}
      </Chip>
      <TeammateModelPicker
        ai={teammate.ai}
        runs={runs}
        open={open}
        anchorRef={anchor}
        placement="top-end"
        noteFor={(harness) =>
          chat && harness !== runs.provider
            ? `Pick a model to go on with ${teammate.name} in ${PROVIDER_LABELS[harness]}, in a new chat below this one.`
            : `${teammate.name}’s jobs run on it, too.`
        }
        onPick={(ai) => {
          void changeTeammate({ ...teammate, ai });
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}
