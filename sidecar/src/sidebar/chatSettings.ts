import { droidHome } from '../droidProfiles.js';
import type {
  Autonomy,
  DroidProfile,
  ModelInfo,
  ProviderKind,
  ProviderStatus,
  SessionSummary,
} from '@droidex/protocol';

import type { ChatLaunch } from '../projects/sessions.js';

/**
 * What session_start asks for. A caller naming only the task inherits the
 * harness, model, reasoning and autonomy of the chat that asked.
 */
export type ChatStartInput = Omit<ChatLaunch, 'cwd' | 'provider' | 'autonomy' | 'droidProfile'> &
  Partial<Pick<ChatLaunch, 'provider' | 'autonomy'>> & {
    profile?: 'main' | DroidProfile;
    workspace?: 'inherit' | 'worktree';
    branch?: string;
    base?: string;
  };

/**
 * What a started chat launches with. It names the task; everything else
 * follows the chat it came from. Its model is resolved against the catalog,
 * and its autonomy is no more than that chat's.
 */
export async function chatSettings(
  owner: SessionSummary,
  requested: ChatStartInput,
  catalog: () => Promise<readonly ProviderStatus[]>,
): Promise<Omit<ChatLaunch, 'cwd'>> {
  const provider = requested.provider ?? owner.provider;
  if (requested.profile !== undefined && provider !== 'droid')
    throw new Error('A Factory account profile is only supported for Droid chats.');
  let droidProfile: SessionSummary['droidProfile'];
  if (provider === 'droid') {
    if (requested.profile === undefined) droidProfile = owner.droidProfile;
    else if (requested.profile !== 'main') droidProfile = requested.profile;
  }
  if (droidProfile) droidHome(droidProfile);
  const sameHarness = provider === owner.provider;
  const modelId = requested.modelId ?? (sameHarness ? owner.modelId : undefined);
  const reasoningEffort =
    requested.reasoningEffort ?? (sameHarness ? owner.reasoningEffort : undefined);
  const autonomy = requested.autonomy ?? owner.autonomy;
  checkWithinAutonomy(owner, autonomy);
  return {
    title: requested.title,
    prompt: requested.prompt,
    provider,
    ...(droidProfile ? { droidProfile } : {}),
    autonomy,
    ...(modelId
      ? {
          modelId: droidProfile
            ? modelId
            : resolveModelId(await catalog(), owner, provider, modelId),
        }
      : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export const AUTONOMY_ORDER: readonly Autonomy[] = ['off', 'low', 'medium', 'high'];

/** A started chat never runs with more autonomy than the chat that started it. */
export function checkWithinAutonomy(owner: SessionSummary, autonomy: Autonomy): void {
  if (AUTONOMY_ORDER.indexOf(autonomy) > AUTONOMY_ORDER.indexOf(owner.autonomy))
    throw new Error('A chat cannot exceed the autonomy of the chat that started it.');
}

/*
 * A harness given a model id it does not know does not fail: it answers with
 * nothing, and the chat comes back empty. So a named model is resolved here
 * against the same catalog the composer offers.
 *
 * A harness can carry one model twice, hosted beside the user's own key for
 * it: `glm-5.3-flash` and `custom:glm-5.3-flash`. A name that fits both
 * resolves to the model the asking chat is already running, because naming
 * your own model never meant "move this chat onto another account". A name
 * that fits several other models is refused rather than guessed.
 */
function resolveModelId(
  catalog: readonly ProviderStatus[],
  owner: SessionSummary,
  provider: ProviderKind,
  modelId: string,
): string {
  const wanted = modelId.trim();
  const models = catalog.find((candidate) => candidate.provider === provider)?.models ?? [];
  // A harness DROIDEX has not probed offers no catalog to check against, and
  // refusing there would block work over something the app cannot know.
  if (!wanted || !models.length) return modelId;
  const named = models.filter((model) => modelAnswersTo(model, wanted));
  const own =
    owner.provider === provider ? named.find((model) => model.id === owner.modelId) : undefined;
  const match =
    own ??
    models.find((model) => model.id === wanted) ??
    (named.length === 1 ? named[0] : undefined);
  if (match) return match.id;
  if (named.length)
    throw new Error(
      `"${wanted}" names ${String(named.length)} models on ${provider}: ${modelList(named)}. Name the one you want by its id.`,
    );
  throw new Error(
    `${provider} has no model "${wanted}". Available here: ${modelList(models.slice(0, 12))}.`,
  );
}

/** Ids and names as a model is spoken about: "GLM-5.3 Flash" is `custom:glm-5.3-flash`. */
function modelAnswersTo(model: ModelInfo, wanted: string): boolean {
  const key = modelKey(wanted);
  return modelKey(model.id) === key || modelKey(model.displayName) === key;
}

function modelKey(value: string): string {
  return value
    .replace(/^custom:/, '')
    .replace(/\[.*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function modelList(models: readonly ModelInfo[]): string {
  return models.map((model) => `${model.id} (${model.displayName})`).join(', ');
}
