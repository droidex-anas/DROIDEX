import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  catalogModel,
  type Autonomy,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderStatus,
  type ReasoningEffort,
  type SessionSummary,
  type Teammate,
} from '@droidex/protocol';
import { reasoningEffortSchema } from '@droidex/protocol/wire';
import { enabledDroidProfiles } from '../droidProfiles.js';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { harnessNames } from '../providers/harnessNames.js';
import { goodModels } from '../teammates/goodModels.js';
import { modelAnswersTo } from './modelNames.js';
import { firstOffered } from './modelOffers.js';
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
  /** Runs it at the model's nearest level that is no higher than the one asked for. */
  nearestEffort?: true;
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
  const effort = requested.effort ?? (inherits ? own.reasoningEffort : undefined);
  const reasoningEffort =
    effort && starter.nearestEffort
      ? nearestEffort(catalogModel(login.models, modelId), effort)
      : effort;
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

const EFFORT_ORDER = reasoningEffortSchema.options;

/** The model's own highest level up to `wanted`, or its lowest. A model with no levels has only its own way. */
function nearestEffort(model: ModelInfo | undefined, wanted: ReasoningEffort) {
  if (!model) return wanted;
  // Persistent mode goes on for hours, and a teammate works in turns that end.
  const offered = EFFORT_ORDER.filter(
    (level) => level !== 'persistent' && model.supportedReasoningEfforts?.includes(level),
  );
  return (
    offered.findLast((level) => EFFORT_ORDER.indexOf(level) <= EFFORT_ORDER.indexOf(wanted)) ??
    offered.at(0) ??
    model.defaultReasoningEffort
  );
}

/** The level a chat's model has nearest to `wanted`. Throws when that changes nothing. */
export async function nearestLevel(
  { provider, droidProfile, modelId, reasoningEffort: runsAt }: SessionSummary,
  wanted: ReasoningEffort,
  catalogs: ChatCatalogs,
): Promise<ReasoningEffort> {
  const login = droidProfile
    ? await catalogs.altCatalog(droidProfile)
    : (await catalogs.catalog()).find((item) => item.provider === provider);
  const level = nearestEffort(
    catalogModel(login?.models ?? [], modelId ?? login?.defaultModelId),
    wanted,
  );
  if (!level) throw new Error('Its model has no reasoning levels.');
  if (level === runsAt)
    throw new Error(`It already runs at ${level}, the nearest level its model has.`);
  return level;
}

/**
 * The level named for the task, else the teammate's own. Auto starts at medium.
 * Persistent mode is no level: nothing starts an hours-long turn by itself.
 */
export function teammateEffort(ai: Teammate['ai'], asked: ReasoningEffort | undefined) {
  if (asked && asked !== 'persistent') return asked;
  return ai.use === 'auto' ? 'medium' : ai.effort;
}

/**
 * What a teammate's chat opens with: the model named with the task, else its
 * own, else the best for its work that has room. Only the folder comes from the
 * calling chat, so an expensive chat does not make an expensive teammate.
 */
export async function teammateSettings(
  { ai, autonomy, preset }: Teammate,
  { folder: callerFolder, harness: caller }: StarterDefaults,
  { title, prompt, folder, worktree, harness, profile, model, effort: asked }: ChatStartInput,
  catalogs: ChatCatalogs,
  limits: Pick<HarnessLimits, 'read'>,
) {
  const effort = teammateEffort(ai, asked);
  const start = (runs: Pick<ChatStartInput, 'harness' | 'profile' | 'model'>) =>
    chatSettings(
      { autonomy, folder: callerFolder, nearestEffort: true },
      { title, prompt, folder, worktree, ...runs, effort },
      catalogs,
    );
  // Droid has several logins, and only naming one says which.
  const droid = harness === 'droid' && !profile ? harness : undefined;
  if ((harness || profile) && !droid) return start({ harness: harness ?? 'droid', profile, model });
  if (!model && ai.use === 'picked' && (!droid || ai.harness === droid))
    return start({ harness: ai.harness, profile: ai.droidProfile, model: ai.model });
  // A review is worth more from another model than wrote the work.
  const wrote = !model && preset === 'reviewer' ? caller?.modelId : undefined;
  const wanted = model ? [model] : goodModels(preset);
  const offer = await firstOffered(wanted, wrote, catalogs, limits, droid);
  if (offer) return start(offer);
  if (droid) return start({ harness: droid, model });
  if (model) throw new Error(`No harness signed in here offers ${model} with room left.`);
  return start({ harness: caller?.provider, profile: caller?.droidProfile });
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
