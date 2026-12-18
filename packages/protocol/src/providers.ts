import type { InstallChannel } from './environment.js';

// Which agent runtime a session runs on. Bound once when the session is
// created and never changed afterwards.
export const PROVIDER_KINDS = [
  'droid',
  'claude',
  'codex',
  'devin',
  'opencode',
  'grok',
  'copilot',
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const ACP_PROVIDER_KINDS = [
  'opencode',
  'grok',
  'copilot',
] as const satisfies readonly ProviderKind[];

export type AcpProviderKind = (typeof ACP_PROVIDER_KINDS)[number];

export interface ProviderCapabilities {
  readonly specMode: boolean;
  readonly fastMode: boolean;
  readonly contextWindow: boolean;
  readonly voice: boolean;
}

export interface ProviderInstallSpec {
  readonly channel: InstallChannel;
  readonly label: string;
  readonly displayCommand: string;
  readonly exec?: { readonly command: string; readonly args: readonly string[] };
}

export interface ProviderDescriptor {
  readonly kind: ProviderKind;
  readonly label: string;
  readonly shortLabel: string;
  readonly commandGroupLabel: string;
  readonly maker: string;
  readonly signInCommand: string;
  readonly usageUrl: string;
  readonly resumeCommand: (quotedId: string) => string;
  readonly capabilities: ProviderCapabilities;
}

const SPEC_MODE = { specMode: true, fastMode: false, contextWindow: false, voice: false };

// Product naming, account destinations, install commands, and session features
// are cross-process facts: the sidecar runs the installers, and the renderer
// shows the same text and capabilities.
export const PROVIDERS: Record<ProviderKind, ProviderDescriptor> = {
  droid: {
    kind: 'droid',
    label: 'Droid',
    shortLabel: 'Droid',
    commandGroupLabel: 'Droid commands',
    maker: 'Factory',
    signInCommand: 'droid',
    usageUrl: 'https://app.factory.ai/settings/usage',
    resumeCommand: (quotedId) => `droid -r ${quotedId}`,
    capabilities: SPEC_MODE,
  },
  claude: {
    kind: 'claude',
    label: 'Claude Code',
    shortLabel: 'Claude',
    commandGroupLabel: 'Claude commands',
    maker: 'Anthropic',
    signInCommand: 'claude',
    usageUrl: 'https://claude.ai/settings/usage',
    resumeCommand: (quotedId) => `claude --resume ${quotedId}`,
    capabilities: { specMode: true, fastMode: true, contextWindow: true, voice: false },
  },
  codex: {
    kind: 'codex',
    label: 'Codex',
    shortLabel: 'Codex',
    commandGroupLabel: 'Codex commands',
    maker: 'OpenAI',
    signInCommand: 'codex login',
    usageUrl: 'https://chatgpt.com/codex/settings/usage',
    resumeCommand: (quotedId) => `codex resume ${quotedId}`,
    capabilities: { specMode: false, fastMode: true, contextWindow: false, voice: true },
  },
  devin: {
    kind: 'devin',
    label: 'Devin',
    shortLabel: 'Devin',
    commandGroupLabel: 'Devin commands',
    maker: 'Cognition',
    signInCommand: 'devin auth login',
    usageUrl: 'https://app.devin.ai',
    resumeCommand: (quotedId) => `devin --resume ${quotedId}`,
    capabilities: SPEC_MODE,
  },
  opencode: {
    kind: 'opencode',
    label: 'OpenCode',
    shortLabel: 'OpenCode',
    commandGroupLabel: 'OpenCode commands',
    maker: 'Anomaly',
    signInCommand: 'opencode auth login',
    usageUrl: 'https://opencode.ai/console',
    resumeCommand: (quotedId) => `opencode --session ${quotedId}`,
    capabilities: SPEC_MODE,
  },
  grok: {
    kind: 'grok',
    label: 'Grok Build',
    shortLabel: 'Grok',
    commandGroupLabel: 'Grok Build commands',
    maker: 'xAI',
    signInCommand: 'grok login',
    usageUrl: 'https://console.x.ai/',
    resumeCommand: (quotedId) => `grok --resume ${quotedId}`,
    capabilities: SPEC_MODE,
  },
  copilot: {
    kind: 'copilot',
    label: 'Copilot CLI',
    shortLabel: 'Copilot',
    commandGroupLabel: 'Copilot commands',
    maker: 'GitHub',
    signInCommand: 'copilot login',
    usageUrl: 'https://github.com/settings/copilot',
    resumeCommand: (quotedId) => `copilot --resume=${quotedId}`,
    capabilities: SPEC_MODE,
  },
};

export function mapProviders<T>(
  read: (provider: ProviderDescriptor) => T,
): Record<ProviderKind, T> {
  return {
    droid: read(PROVIDERS.droid),
    claude: read(PROVIDERS.claude),
    codex: read(PROVIDERS.codex),
    devin: read(PROVIDERS.devin),
    opencode: read(PROVIDERS.opencode),
    grok: read(PROVIDERS.grok),
    copilot: read(PROVIDERS.copilot),
  };
}

export const PROVIDER_LABELS: Record<ProviderKind, string> = /* @__PURE__ */ mapProviders(
  (provider) => provider.label,
);

export const PROVIDER_SIGN_IN_COMMANDS: Record<ProviderKind, string> = /* @__PURE__ */ mapProviders(
  (provider) => provider.signInCommand,
);

export const HARNESS_CLI_PROVIDER_KINDS = [
  'claude',
  'codex',
  'devin',
  'opencode',
  'grok',
  'copilot',
] as const satisfies readonly Exclude<ProviderKind, 'droid'>[];

export { PROVIDER_INSTALLERS } from './providerInstallers.js';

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
