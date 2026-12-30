import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  LISTED_HARNESSES,
  catalogModel,
  type Autonomy,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderStatus,
  type SessionSummary,
  type Teammate,
} from '@droidex/protocol';
import { enabledDroidProfiles } from '../droidProfiles.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { harnessNames } from '../providers/harnessNames.js';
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

type LoginModels = Pick<ProviderStatus, 'models' | 'defaultModelId'>;

export interface ChatCatalogs {
  catalog(): Promise<readonly ProviderStatus[]>;
  /** What Droid lists for an Alt account, or a rejection saying why it cannot be read. */
  altCatalog(profile: DroidProfile): Promise<LoginModels>;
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
  catalogs: ChatCatalogs,
) {
  const own = starter.harness;
  const provider = requested.harness ?? own?.provider;
  if (!provider) throw new Error('harness is required: name the harness the chat runs on.');
  const sameHarness = provider === own?.provider;
  const profile = requested.profile ?? (sameHarness ? own.droidProfile : undefined);
  const droidProfile = profile ? resolveProfile(provider, profile) : undefined;
  const cwd = await chatFolder(starter, requested);
  const status = (await catalogs.catalog()).find((item) => item.provider === provider);
  if (status?.readiness !== 'ready' && !(droidProfile && status?.readiness === 'unauthenticated'))
    throw new Error(`${harnessNames[provider]} is not installed or not signed in here.`);
  const login = droidProfile ? await catalogs.altCatalog(droidProfile) : status;
  // Another account of the same harness may not offer the starter's model. Its effort stays with it.
  const inherits =
    sameHarness && (own.droidProfile === droidProfile || !!catalogModel(login.models, own.modelId));
  const inherited = inherits ? own.modelId : undefined;
  const modelId = requested.model
    ? resolveModelId(provider, login.models, inherited, requested.model)
    : (inherited ?? login.defaultModelId);
  const reasoningEffort = requested.effort ?? (inherits ? own.reasoningEffort : undefined);
  if (requested.ultracode && !catalogModel(login.models, modelId)?.supportsUltracode)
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

/**
 * What a teammate's chat opens with. Only the folder comes from the calling
 * chat, so an expensive chat does not make an expensive teammate.
 */
export async function teammateSettings(
  { ai, autonomy }: Teammate,
  starter: StarterDefaults,
  { title, prompt, folder, worktree }: ChatStartInput,
  catalogs: ChatCatalogs,
  limits: Pick<HarnessLimits, 'read'>,
) {
  const start = (own: Pick<ChatStartInput, 'harness' | 'profile' | 'model' | 'effort'>) =>
    chatSettings(
      { autonomy, folder: starter.folder },
      { title, prompt, folder, worktree, ...own },
      catalogs,
    );
  const caller = starter.harness;
  if (ai.use === 'other') {
    const statuses = await catalogs.catalog();
    const others = LISTED_HARNESSES.filter(
      (harness) =>
        harness !== caller?.provider &&
        statuses.find(({ provider }) => provider === harness)?.readiness === 'ready',
    );
    for (const harness of others) {
      const usage = await limits.read(harness, { profile: 'main' });
      if (usage.harnesses.at(0)?.state !== 'over') return start({ harness });
    }
  }
  return start(
    ai.use === 'picked'
      ? { harness: ai.harness, profile: ai.droidProfile, model: ai.model, effort: ai.effort }
      : { harness: caller?.provider, profile: caller?.droidProfile },
  );
}

// A hosted model and the user's custom model can share a display name. Prefer
// the caller's own binding rather than silently changing the account billed.
function resolveModelId(
  provider: ProviderKind,
  models: readonly ModelInfo[],
  inherited: string | undefined,
  modelId: string,
): string {
  const wanted = modelId.trim();
  const named = models.filter((model) => modelAnswersTo(model, wanted));
  const match =
    // Only the custom model itself is called by its custom id.
    named.find((model) => model.isCustom && model.id === wanted) ??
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
