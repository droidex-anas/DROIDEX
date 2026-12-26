import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  catalogModel,
  type Autonomy,
  type ModelInfo,
  type ProviderKind,
  type ProviderStatus,
  type SessionSummary,
} from '@droidex/protocol';
import { droidHome, enabledDroidProfiles } from '../droidProfiles.js';
import { readFactoryDefaults } from '../history.js';
import { harnessNames } from '../providers/providerKind.js';
import type { ChatStartInput } from './sessionStartTool.js';

export const AUTONOMY_ORDER: readonly Autonomy[] = ['off', 'low', 'medium', 'high', 'bypass'];

function resolveProfile(provider: ProviderKind, profile: string) {
  if (provider !== 'droid') throw new Error('profile: only Droid has profiles.');
  if (profile === 'main') return undefined;
  const enabled = enabledDroidProfiles().find((candidate) => candidate === profile);
  if (!enabled) throw new Error(`${profile} is not an enabled Droid profile.`);
  return enabled;
}

/** What a started chat takes from whoever started it when the input leaves it out. */
export interface StarterDefaults {
  autonomy: Autonomy;
  /** '' when the starter has no folder to give. */
  folder: string;
  /** The starter's own harness settings. An agent outside DROIDEX has none. */
  harness?: Pick<
    SessionSummary,
    'provider' | 'droidProfile' | 'modelId' | 'reasoningEffort' | 'ultracode'
  >;
}

async function chatFolder(starter: StarterDefaults, requested: ChatStartInput) {
  const cwd = requested.folder ?? starter.folder;
  if (
    cwd &&
    (!isAbsolute(cwd) ||
      !(await stat(cwd).then(
        (info) => info.isDirectory(),
        () => false,
      )))
  )
    throw new Error(`${cwd} is not a folder on this computer.`);
  if (!cwd && requested.worktree)
    throw new Error('worktree needs a folder in a Git repository; give folder.');
  return cwd;
}

export async function chatSettings(
  starter: StarterDefaults,
  requested: ChatStartInput,
  catalog: () => Promise<readonly ProviderStatus[]>,
) {
  const own = starter.harness;
  const provider = requested.harness ?? own?.provider;
  if (!provider) throw new Error('harness is required: name the harness the chat runs on.');
  const sameHarness = provider === own?.provider;
  const profile = requested.profile ?? (sameHarness ? own.droidProfile : undefined);
  const droidProfile = profile ? resolveProfile(provider, profile) : undefined;
  const cwd = await chatFolder(starter, requested);
  const status = (await catalog()).find((item) => item.provider === provider);
  if (status?.readiness !== 'ready' && !(droidProfile && status?.readiness === 'unauthenticated'))
    throw new Error(`${harnessNames[provider]} is not installed or not signed in here.`);
  // Alt accounts validate exact ids against their own catalog when Droid opens.
  const inherited = sameHarness ? own.modelId : undefined;
  let modelId = requested.model ?? inherited;
  if (requested.model && !droidProfile)
    modelId = resolveModelId(status, inherited, requested.model);
  modelId ??= droidProfile
    ? readFactoryDefaults(droidHome(droidProfile)).modelId
    : status.defaultModelId;
  const reasoningEffort = requested.effort ?? (sameHarness ? own.reasoningEffort : undefined);
  if (requested.ultracode && !catalogModel(status.models, modelId)?.supportsUltracode)
    throw new Error(`${modelId ?? harnessNames[provider]} cannot run Ultracode here.`);
  // A chat started at a level of its own does not take on the starter's Ultracode.
  const inheritsUltracode = sameHarness && requested.effort === undefined;
  const ultracode = requested.ultracode ?? (inheritsUltracode ? own.ultracode : undefined);
  return {
    title: requested.title,
    provider,
    cwd,
    autonomy: starter.autonomy,
    ...(modelId ? { modelId } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(ultracode ? { ultracode } : {}),
    ...(droidProfile ? { droidProfile } : {}),
  };
}

// A hosted model and the user's custom model can share a display name. Prefer
// the caller's own binding rather than silently changing the account billed.
function resolveModelId(
  status: ProviderStatus,
  inherited: string | undefined,
  modelId: string,
): string {
  const wanted = modelId.trim();
  const { models, provider } = status;
  const named = models.filter((model) => modelAnswersTo(model, wanted));
  const match =
    named.find((model) => model.id === inherited) ??
    catalogModel(models, wanted) ??
    (named.length === 1 ? named[0] : undefined);
  if (match) return match.id;
  if (named.length)
    throw new Error(
      `"${wanted}" names ${String(named.length)} models on ${harnessNames[provider]}. Name the one you want by its id.`,
    );
  throw new Error(`${wanted} is not a ${harnessNames[provider]} model here.`);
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
