import { useRef, useState } from 'react';
import type { SessionSummary, Teammate } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { Chip } from '../../components/ui/Chip';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { capitalize } from '../../lib/reasoningEffort';
import { newChatSettings } from '../../lib/sideChats';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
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

/** What a teammate runs on, and what to call it. A picked one shows before its chat has turned to it. */
export function useRuns(ai: Teammate['ai'], choice?: Runs) {
  const runs = useStoreSelector((state) => runsOn(state, ai, choice), shallowEqual);
  const { model, name } = useRunsModel(runs);
  if (!choice && ai.use === 'auto')
    return { runs, settled: false, name: 'Auto', effort: undefined };
  if (ai.use === 'auto') return { runs, settled: true, name: `Auto · ${name}`, effort: undefined };
  const effort = runs.reasoningEffort ?? model?.defaultReasoningEffort;
  return { runs, settled: true, name, effort: effort && capitalize(effort) };
}

/**
 * The model chip of a teammate's composer, which picks its model and level. Another one
 * carries on in the chat it has; another harness opens a new one.
 */
export function TeammateModelChip({
  teammate,
  chat,
  choice,
  onPick = (ai) => void changeTeammate({ ...teammate, ai }),
}: {
  teammate: Teammate;
  /** The chat its next message goes to. */
  chat?: SessionSummary | undefined;
  /** What Auto would open that chat with. */
  choice: Runs | undefined;
  /** For one that is not saved yet. */
  onPick?: ((ai: Teammate['ai']) => void) | undefined;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { runs, settled, name, effort } = useRuns(teammate.ai, chat ?? choice);

  return (
    <>
      <Chip
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Model: ${name}${effort ? `, reasoning ${effort.toLowerCase()}` : ''}`}
        icon={
          settled ? <ModelIcon provider={PROVIDER_MARKS[runs.provider]} size={14} /> : undefined
        }
        className="max-w-52"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="truncate text-primary">{name}</span>
        {effort && <span className="shrink-0 text-muted">{effort}</span>}
      </Chip>
      <TeammateModelPicker
        ai={teammate.ai}
        runs={runs}
        open={open}
        anchorRef={anchor}
        placement="top-end"
        onPick={onPick}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}
