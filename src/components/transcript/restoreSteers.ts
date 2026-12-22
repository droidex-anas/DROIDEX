import type { Action } from '../../hooks/useStore';
import type { QueuedPrompt } from '../../lib/promptQueue';
import {
  beginSteerWithdrawal,
  endSteerWithdrawal,
  localSteersOf,
  takeSteerPrompt,
} from '../../lib/localSteers';
import type { ProviderMention, SessionSummary } from '@droidex/protocol';

// A taken-back steer always returns as a whole prompt, so the composer only
// adds it to whatever draft is there. Without the saved prompt (after a
// reload) the sidecar's text stands in; with neither there is nothing to add.
export function restoreSteer(
  dispatch: (action: Action) => void,
  appSessionId: string,
  steerId: string,
  text?: string,
  mentions?: ProviderMention[],
): void {
  endSteerWithdrawal(steerId);
  const saved = takeSteerPrompt(steerId);
  const prompt: QueuedPrompt | undefined =
    saved ??
    (text === undefined
      ? undefined
      : { id: steerId, text, skills: [], files: [], ...(mentions ? { mentions } : {}) });
  if (!prompt) return;
  dispatch({ type: 'SEED_COMPOSER', text: prompt.text, appSessionId, focus: true, prompt });
}

// Stop drops every steer the model has not taken in yet, so the ones the user
// typed in this window go back to the composer instead of vanishing. Messages
// DROIDEX or a lead sent have no saved prompt here and stay dropped.
export function returnSteersOnStop(
  dispatch: (action: Action) => void,
  appSessionId: string,
  listed: SessionSummary['pendingSteers'] = [],
): void {
  const ids = new Set([...listed, ...localSteersOf(appSessionId)].map((steer) => steer.id));
  for (const id of ids) {
    // One already being taken back restores itself.
    if (beginSteerWithdrawal(id)) restoreSteer(dispatch, appSessionId, id);
  }
}
