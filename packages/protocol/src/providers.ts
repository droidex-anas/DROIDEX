// Which agent runtime a session runs on. Bound once when the session is
// created and never changed afterwards.
export const PROVIDER_KINDS = [
  'droid',
  'claude',
  'codex',
  'devin',
  'opencode',
  'grok',
  'gemini',
  'cursor',
  'pi',
  'amp',
  'antigravity',
  'copilot',
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const ACP_PROVIDER_KINDS = [
  'opencode',
  'grok',
  'gemini',
  'cursor',
  'pi',
  'amp',
  'antigravity',
  'copilot',
] as const satisfies readonly ProviderKind[];

export type AcpProviderKind = (typeof ACP_PROVIDER_KINDS)[number];

// Product naming and terminal sign-in commands are cross-process facts: the
// sidecar uses them in readiness errors and the renderer shows the same text.
export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  droid: 'Droid',
  claude: 'Claude Code',
  codex: 'Codex',
  devin: 'Devin',
  opencode: 'OpenCode',
  grok: 'Grok Build',
  gemini: 'Gemini CLI',
  cursor: 'Cursor CLI',
  pi: 'Pi',
  amp: 'Amp',
  antigravity: 'Antigravity CLI',
  copilot: 'Copilot CLI',
};

export const PROVIDER_SIGN_IN_COMMANDS: Record<ProviderKind, string> = {
  droid: 'droid',
  claude: 'claude',
  codex: 'codex login',
  devin: 'devin auth login',
  opencode: 'opencode auth login',
  grok: 'grok login',
  gemini: 'gemini',
  cursor: 'cursor-agent login',
  pi: 'pi',
  amp: 'amp login',
  antigravity: 'agy login',
  copilot: 'copilot login',
};

export const HARNESS_CLI_PROVIDER_KINDS = PROVIDER_KINDS.filter(
  (kind): kind is Exclude<ProviderKind, 'droid'> => kind !== 'droid',
);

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
