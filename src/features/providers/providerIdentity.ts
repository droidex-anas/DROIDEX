import type { MARK_PATHS } from '../../components/ModelIcon';
import {
  HARNESSES,
  catalogModel,
  mapHarnesses,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderReadiness,
  type ProviderStatus,
} from '@droidex/protocol';

export const PROVIDER_LABELS = mapHarnesses<string>((provider) => HARNESSES[provider].name);

// Each Alt profile is signed in through its own wrapper command.
export const DROID_PROFILE_LOGINS: Record<DroidProfile, { label: string; command: string }> = {
  alt: { label: 'Alt', command: 'droid-alt' },
  alt2: { label: 'Alt 2', command: 'droid-alt2' },
};

// Every definition's mark has to be one ModelIcon draws.
export const PROVIDER_MARKS = mapHarnesses<keyof typeof MARK_PATHS>(
  (provider) => HARNESSES[provider].mark,
);

// A provider whose sessions can plan before they act, so the composer offers
// the Spec toggle for a chat on it.
export function supportsSpecMode(provider: ProviderKind): boolean {
  return HARNESSES[provider].autonomy.specMode;
}

// A successful probe can establish readiness without identifying an account.
export function readyProviderSignIn(
  status: ProviderStatus,
): { state: 'ready'; account?: string } | { state: 'signin' } {
  const { readyAccount, reportsAccount } = HARNESSES[status.provider].signIn;
  const account = status.accountLabel ?? readyAccount;
  if (account) return { state: 'ready', account };
  return reportsAccount ? { state: 'signin' } : { state: 'ready' };
}

const READINESS_REASONS: Record<Exclude<ProviderReadiness, 'ready'>, string> = {
  missing: 'Not installed',
  unauthenticated: 'Sign in required',
  unsupported: 'Not supported here',
  error: 'Unavailable',
};

// Why a provider cannot be picked. A ready provider needs no explanation and a
// missing status means the sidecar has not reported yet.
export function providerUnavailableReason(status: ProviderStatus | undefined): string | null {
  if (!status) return 'Checking availability…';
  if (status.readiness === 'ready') return null;
  // A provider that reports a blank message still needs a reason shown.
  const message = status.message?.trim();
  if (message) return message;
  return READINESS_REASONS[status.readiness];
}

// How one harness reads in the harness picker: its name, and why it cannot be
// picked when it cannot.
export function harnessChoice(
  provider: ProviderKind,
  statuses: ProviderStatus[],
): { disabled: boolean; label: string } {
  const name = PROVIDER_LABELS[provider];
  const reason = providerUnavailableReason(statuses.find((entry) => entry.provider === provider));
  return { disabled: reason !== null, label: reason ? `${name}\n${reason}` : name };
}

// The sidecar republishes every status on each probe round, usually unchanged.
// Keeping the previous object for an unchanged status (and the previous array
// when nothing changed) spares the composer and an open picker a full re-render
// of their catalogs.
export function reuseUnchangedStatuses(
  previous: ProviderStatus[],
  next: ProviderStatus[],
): ProviderStatus[] {
  const merged = next.map((status) => {
    const prior = previous.find((entry) => entry.provider === status.provider);
    return prior && JSON.stringify(prior) === JSON.stringify(status) ? prior : status;
  });
  const unchanged =
    merged.length === previous.length && merged.every((status, i) => status === previous[i]);
  return unchanged ? previous : merged;
}

// Shared so a provider with no status yet keeps a stable identity across
// renders and the popover's memos are not invalidated every frame.
const NO_MODELS: ModelInfo[] = [];

// The models a composer offers for a provider. Droid's are the CLI catalog the
// sidecar publishes; every other provider carries its own on its status. A
// provider that cannot run offers none, however fresh the cache is — the rule
// providerStatus.ts already applies to a missing CLI. A provider with no status
// yet has not been judged, so its catalog still shows.
export function providerModelCatalog(
  provider: ProviderKind,
  droidModels: ModelInfo[],
  statuses: ProviderStatus[],
): ModelInfo[] {
  const status = statuses.find((entry) => entry.provider === provider);
  if (status && status.readiness !== 'ready') return NO_MODELS;
  if (provider === 'droid') return droidModels;
  return status?.models ?? NO_MODELS;
}

// Why a harness's model list is empty, or undefined while it has models to list.
export function modelsUnlistedReason(
  provider: ProviderKind,
  catalog: ModelInfo[],
  statuses: ProviderStatus[],
): string | undefined {
  if (catalog.length > 0) return undefined;
  const status = statuses.find((entry) => entry.provider === provider);
  return providerUnavailableReason(status) ?? 'Loading models…';
}

// The model a chat on this provider starts on when it pins none: the default its
// harness reports, named by the provider's own catalog. An id the catalog does
// not list still names itself, which is better than calling it "Default". A
// catalog that carries its default only as a row flag still names that row.
export function providerDefaultModel(
  provider: ProviderKind,
  catalog: ModelInfo[],
  statuses: ProviderStatus[],
): ModelInfo | undefined {
  const status = statuses.find((entry) => entry.provider === provider);
  // A provider that cannot run offers no models, so it offers no default to
  // start on either — the same rule its catalog follows.
  if (status && status.readiness !== 'ready') return undefined;
  const id = status?.defaultModelId;
  if (id)
    return catalog.find((model) => model.id === id) ?? { id, displayName: id, isCustom: false };
  return catalog.find((model) => model.isDefault && !model.isCustom);
}

// A model that is not in this provider's catalog, or that the account cannot run,
// is not a selection here — a
// stale pick, or one belonging to another provider — so it reads as "no
// selection" and the provider's own default is used instead. The stored
// preference is left alone; only what is sent is narrowed. An empty catalog is
// not a judgement while its provider is unprobed: nothing has been published
// yet, so a preference stands rather than being dropped on a slow start.
export function providerModelSelection(
  provider: ProviderKind,
  modelId: string | undefined,
  catalog: ModelInfo[],
  statuses: ProviderStatus[],
): string | undefined {
  if (modelId === undefined) return undefined;
  const status = statuses.find((entry) => entry.provider === provider);
  // Droid's catalog arrives after boot, so while Droid can run an empty one is
  // not yet a verdict on a pinned model. The other providers publish their
  // models with their readiness, so once they have answered an empty catalog
  // means the id is not theirs.
  if (catalog.length === 0)
    return !status || (provider === 'droid' && status.readiness === 'ready') ? modelId : undefined;
  const model = catalogModel(catalog, modelId);
  return model?.unavailableReason ? undefined : model?.id;
}

/** The id the harness's own CLI picks a conversation back up by. */
export function sessionResumeId(session: {
  provider: ProviderKind;
  providerSessionId?: string;
  resumeId?: string;
}): string | undefined {
  return HARNESSES[session.provider].cli.resumesByOwnId
    ? session.resumeId
    : session.providerSessionId;
}

export function sessionResumeCommand(provider: ProviderKind, quotedId: string): string {
  return `${HARNESSES[provider].cli.resume}${quotedId}`;
}
