// Which agent runtime a session runs on. Bound once when the session is
// created and never changed afterwards.
export const PROVIDER_KINDS = ['droid', 'claude', 'codex', 'devin', 'opencode'] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

// The harnesses that can answer one question without tools and without leaving
// a chat behind. Devin cannot: its agents have tools, but for one that takes no model.
export const ANSWERING_PROVIDERS = ['claude', 'codex', 'droid', 'opencode'] as const;

export type AnsweringProvider = (typeof ANSWERING_PROVIDERS)[number];

// Those that also know a small model of their own to ask when the user picks none.
export const SMALL_MODEL_PROVIDERS = ['claude', 'codex'] as const;

// An extra Factory login a Droid chat runs on. Main, the default, has no profile.
// Each Alt profile uses its own wrapper command and HOME directory.
export const DROID_PROFILES = ['alt', 'alt2'] as const;

export type DroidProfile = (typeof DROID_PROFILES)[number];

// What a provider can do for the user right now. Derived in the sidecar from
// what it already knows about each runtime; the renderer only presents it.
export const PROVIDER_READINESS = [
  'ready',
  'missing',
  'unauthenticated',
  'unsupported',
  'error',
] as const;

export type ProviderReadiness = (typeof PROVIDER_READINESS)[number];
