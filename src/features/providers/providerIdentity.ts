import type { MARK_PATHS } from '../../components/ModelIcon';
import {
  PROVIDERS,
  PROVIDER_KINDS,
  PROVIDER_LABELS,
  PROVIDER_SIGN_IN_COMMANDS,
  mapProviders,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderReadiness,
  type ProviderStatus,
} from '@droidex/protocol';
import { PROVIDER_VISUALS } from './providerVisuals';

export { PROVIDER_LABELS, PROVIDER_SIGN_IN_COMMANDS };

// Each Alt profile is signed in through its own wrapper command.
export const DROID_PROFILE_LOGINS: Record<DroidProfile, { label: string; command: string }> = {
  alt: { label: 'Alt', command: 'droid-alt' },
  alt2: { label: 'Alt 2', command: 'droid-alt2' },
};

// Where each harness's account usage is managed: the page its own limit
// message sends people to.
export const PROVIDER_USAGE_URLS: Record<ProviderKind, string> = mapProviders(
  (provider) => provider.usageUrl,
);

// Harness marks share one size across the provider pickers.
export const PROVIDER_MARKS: Record<ProviderKind, keyof typeof MARK_PATHS> = mapProviders(
  (provider) => PROVIDER_VISUALS[provider.kind].mark,
);

// A provider whose sessions can plan before they act, so the composer offers
// the Spec toggle for a chat on it. Mission Control and compaction remain
// Droid's own subsystems.
export function supportsSpecMode(provider: ProviderKind): boolean {
  return PROVIDERS[provider].capabilities.specMode;
}

const READINESS_REASONS: Record<Exclude<ProviderReadiness, 'ready'>, string> = {
  missing: 'Not installed',
  unauthenticated: 'Sign in required',
  unsupported: 'Not supported here',
  error: 'Unavailable',
};

// Why a provider cannot run, for harness settings and for the project form,
// which says the same thing before a project is started. A ready provider
// needs no explanation and a missing status means the sidecar has not reported
// yet.
export function providerUnavailableReason(status: ProviderStatus | undefined): string | null {
  if (!status) return 'Checking availability…';
  if (status.readiness === 'ready') return null;
  // A provider that reports a blank message still needs a reason shown.
  const message = status.message?.trim();
  if (message) return message;
  return READINESS_REASONS[status.readiness];
}

export function providerEnabled(
  provider: ProviderKind,
  enabledAgents: readonly ProviderKind[] | undefined,
): boolean {
  return enabledAgents === undefined || enabledAgents.includes(provider);
}

// The harnesses a new chat can run on and the user chose in setup. Setup for
// the rest belongs in onboarding, not in every model picker.
export function runnableProviders(
  statuses: ProviderStatus[],
  enabledAgents?: readonly ProviderKind[],
): ProviderKind[] {
  return PROVIDER_KINDS.filter(
    (provider) =>
      providerEnabled(provider, enabledAgents) &&
      statuses.find((entry) => entry.provider === provider)?.readiness === 'ready',
  );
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
// non-Droid provider that cannot run offers none, however fresh the cache is.
// Droid's catalog is shared by its Main and Alt profiles, whose sign-ins are
// checked when their sessions open, so the Main profile's readiness must not
// erase it. A provider with no status yet has not been judged, so its catalog
// still shows.
export function providerModelCatalog(
  provider: ProviderKind,
  droidModels: ModelInfo[],
  statuses: ProviderStatus[],
): ModelInfo[] {
  const status = statuses.find((entry) => entry.provider === provider);
  if (provider === 'droid') return droidModels;
  if (status && status.readiness !== 'ready') return NO_MODELS;
  return status?.models ?? NO_MODELS;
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
  // A non-Droid provider that cannot run offers no models, so it offers no
  // default to start on either — the same rule its catalog follows.
  if (provider !== 'droid' && status && status.readiness !== 'ready') return undefined;
  const id = status?.defaultModelId;
  if (id)
    return catalog.find((model) => model.id === id) ?? { id, displayName: id, isCustom: false };
  return catalog.find((model) => model.isDefault && !model.isCustom);
}

// A model that is not in this provider's catalog is not a selection here — a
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
  return catalog.some((model) => model.id === modelId) ? modelId : undefined;
}

// How each harness's own CLI picks a conversation back up, and the id it takes.
// Droid, Claude Code, Devin and the ACP harnesses resume by the session id
// DROIDEX pinned; Codex mints its own thread id, which is the only one its CLI knows.
export function sessionResumeId(session: {
  provider: ProviderKind;
  providerSessionId?: string;
  resumeId?: string;
}): string | undefined {
  return session.provider === 'codex' ? session.resumeId : session.providerSessionId;
}

export function sessionResumeCommand(provider: ProviderKind, quotedId: string): string | undefined {
  return PROVIDERS[provider].resumeCommand(quotedId);
}
