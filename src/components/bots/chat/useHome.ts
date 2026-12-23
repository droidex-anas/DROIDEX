import { useEffect } from 'react';
import type { ModelInfo, ReasoningEffort } from '@droidex/protocol';
import {
  providerDefaultModel,
  providerModelCatalog,
} from '../../../features/providers/providerIdentity';
import { shallowEqual, useStoreSelector } from '../../../hooks/useStore';
import { listModels, refreshProviders } from '../../../lib/commands';
import { offersReasoningEffort } from '../../../lib/reasoningEffort';
import { HOME_AGENTS, type BotAgent, type HomeAgent } from '../kit/botAgents';
import type { BotHomeSettings } from '../kit/contract';

export interface Home {
  provider: HomeAgent;
  /** The agent's own default first; empty until it has reported its models. */
  models: ModelInfo[];
  model: ModelInfo | undefined;
  /** The levels to choose between; empty when the model offers no choice. */
  efforts: ReasoningEffort[];
  effort: ReasoningEffort | undefined;
}

/**
 * What the bot runs on: your pick for as long as that agent is on the team, or
 * else the first one there that can, on its own defaults. Null when none can.
 */
export function useHome(picked: BotHomeSettings | null, team: readonly BotAgent[]): Home | null {
  const { droidModels, statuses } = useStoreSelector(
    (state) => ({ droidModels: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  useEffect(() => {
    refreshProviders();
    listModels();
  }, []);

  const kept = picked && team.includes(picked.login.provider) ? picked : null;
  const provider = kept?.login.provider ?? HOME_AGENTS.find((agent) => team.includes(agent));
  if (!provider) return null;

  const catalog = providerModelCatalog(provider, droidModels, statuses);
  const usual = providerDefaultModel(provider, catalog, statuses);
  const models = usual ? [usual, ...catalog.filter(({ id }) => id !== usual.id)] : catalog;
  const model = models.find(({ id }) => id === kept?.modelId) ?? models.at(0);
  const supported = model?.supportedReasoningEfforts ?? [];
  const efforts = offersReasoningEffort(model) && supported.length > 1 ? supported : [];
  const wanted = kept?.reasoningEffort;
  const effort = wanted && efforts.includes(wanted) ? wanted : model?.defaultReasoningEffort;
  return { provider, models, model, efforts, effort };
}

/** The same, in the words of the bot's contract. */
export function homeSettings({ provider, model, effort }: Home): BotHomeSettings {
  return {
    login: { provider },
    ...(model && { modelId: model.id }),
    ...(model && effort && { reasoningEffort: effort }),
  };
}
