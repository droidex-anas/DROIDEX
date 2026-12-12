import type { AuthenticateResponse, InitializeResponse } from '@agentclientprotocol/sdk/unstable';
import { ACP_PROVIDER_KINDS, type AcpProviderKind, type ProviderKind } from '@droidex/protocol';
import { childEnv } from '../../childEnv.js';
import { openCodeEnvironment } from './openCodePermissionConfig.js';
import { isOpenCodeHarnessProcess } from './openCodeHarnessProcesses.js';

export type AcpHarnessKind = AcpProviderKind;

export interface AcpHarness {
  kind: AcpHarnessKind;
  executableName: string;
  executableEnv: string;
  acpArgs: readonly string[];
  installHint: string;
  userBinDirectory?: string;
  windowsBinDirectory?: string;
  environment?: (base?: NodeJS.ProcessEnv) => Record<string, string>;
  clientCapabilityMeta?: Record<string, unknown>;
  initializeMeta?: Record<string, unknown>;
  authMethod?: (initialized: InitializeResponse) => string | undefined;
  authAccountLabel?: (methodId: string, response: AuthenticateResponse) => string | undefined;
  controlsHarnessProcess?: (command: string) => boolean | 'self';
  modeValues?: { auto: readonly string[]; spec: readonly string[] };
  catalogMethod?: string;
  scanModelEfforts?: boolean;
  minimumScanAgentVersion?: string;
  uniformEfforts?: boolean;
  versionArgs?: readonly string[];
  /** A binary name that distinguishes this product's install from another CLI with the same command name. */
  installMarkerExecutable?: string;
  /** A resolved binary target owned by another product, which must not satisfy this command name. */
  incompatibleTargetExecutable?: string;
  authenticationProbe?: {
    executableName: string;
    args: readonly string[];
    signedOutOutput: string;
  };
}

function fixedAuthMethod(methodId: string) {
  return (initialized: InitializeResponse) =>
    initialized.authMethods?.some((method) => method.id === methodId) ? methodId : undefined;
}

function cursorEnvironment(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return { ...childEnv(base), NO_OPEN_BROWSER: 'true' };
}

function grokAuthMethod(initialized: InitializeResponse): string | undefined {
  // Grok resolves credential precedence while building its auth methods;
  // re-deriving it here can choose a stale credential over the refreshed one.
  const preferred = initialized._meta?.defaultAuthMethodId;
  return typeof preferred === 'string' &&
    initialized.authMethods?.some((method) => method.id === preferred)
    ? preferred
    : undefined;
}

function grokAccountLabel(methodId: string, response: AuthenticateResponse): string {
  const meta = response._meta ?? {};
  const text = (key: string) => {
    const value = meta[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  return (
    text('email') ??
    text('team_name') ??
    text('subscription_tier') ??
    (methodId === 'xai.api_key' ? 'API key' : 'Grok account')
  );
}

function grokHarnessProcess(command: string): boolean | 'self' {
  const line = command.trim();
  if (line.startsWith('/bin/sh -c ') && /(?:^|\s)grok-agent-host-supervisor(?:\s|$)/.test(line)) {
    return 'self';
  }
  if (/(?:^|\s)\S*\/host-dist\/bin\/xai-grok-agent-host\.cjs\s+--listen(?:\s|$)/.test(line)) {
    return 'self';
  }
  return line.startsWith(
    '/bin/sh -c \\012command -p cat || exit\\012command -p sleep "$stop_bound"',
  );
}

// pi-acp's persistent `pi` child is the provider runtime. Its own children are
// user-visible work, so hide only that row.
function piHarnessProcess(command: string): 'self' | false {
  const line = command.trim();
  if (!/(?:^|\s)(?:\S*\/)?pi(?:\.(?:cmd|exe|bat))?(?:\s|$)/.test(line)) return false;
  return /\s--mode\s+rpc(?:\s|$)/.test(line) && /\s--no-themes(?:\s|$)/.test(line) ? 'self' : false;
}

// amp-acp keeps one Amp CLI process per session for its streaming transport.
// Its descendants can be user work, so hide only the transport row.
function ampHarnessProcess(command: string): 'self' | false {
  const line = command.trim();
  if (!/(?:^|\s)(?:\S*\/)?amp(?:\.(?:cmd|exe|bat))?(?:\s|$)/.test(line)) return false;
  return /\s--execute(?:\s|$)/.test(line) &&
    /\s--stream-json(?:-thinking)?(?:\s|$)/.test(line) &&
    /\s--no-archive-after-execute(?:\s|$)/.test(line)
    ? 'self'
    : false;
}

export const ACP_HARNESSES = {
  opencode: {
    kind: 'opencode',
    executableName: 'opencode',
    executableEnv: 'OPENCODE_PATH',
    windowsBinDirectory: 'AppData/Roaming/npm',
    acpArgs: ['acp'],
    installHint: 'Install OpenCode, then run opencode auth login.',
    userBinDirectory: '.opencode/bin',
    environment: openCodeEnvironment,
    controlsHarnessProcess: isOpenCodeHarnessProcess,
    scanModelEfforts: true,
    modeValues: { auto: ['build', 'agent', 'default'], spec: ['plan'] },
  },
  grok: {
    kind: 'grok',
    executableName: 'grok',
    executableEnv: 'GROK_PATH',
    acpArgs: ['--no-auto-update', 'agent', 'stdio'],
    userBinDirectory: '.grok/bin',
    installMarkerExecutable: 'agent-host',
    controlsHarnessProcess: grokHarnessProcess,
    scanModelEfforts: true,
    modeValues: { auto: ['default'], spec: ['plan'] },
    installHint: 'Install Grok Build, then run grok login.',
    initializeMeta: { clientType: 'extension', clientIdentifier: 'droidex' },
    authMethod: grokAuthMethod,
    authAccountLabel: grokAccountLabel,
  },
  gemini: {
    kind: 'gemini',
    executableName: 'gemini',
    executableEnv: 'GEMINI_PATH',
    windowsBinDirectory: 'AppData/Roaming/npm',
    acpArgs: ['--acp'],
    installHint: 'Install Gemini CLI, then run gemini and sign in.',
    modeValues: { auto: ['default'], spec: ['plan'] },
  },
  cursor: {
    kind: 'cursor',
    executableName: 'cursor-agent',
    executableEnv: 'CURSOR_AGENT_PATH',
    windowsBinDirectory: 'AppData/Local/cursor-agent',
    acpArgs: ['acp'],
    installHint: 'Install Cursor CLI, then run cursor-agent login.',
    incompatibleTargetExecutable: 'agent-host',
    catalogMethod: 'cursor/list_available_models',
    clientCapabilityMeta: { parameterizedModelPicker: true },
    environment: cursorEnvironment,
    authMethod: fixedAuthMethod('cursor_login'),
    modeValues: { auto: ['agent', 'default'], spec: ['plan'] },
  },
  pi: {
    kind: 'pi',
    executableName: 'pi-acp',
    executableEnv: 'PI_ACP_PATH',
    windowsBinDirectory: 'AppData/Roaming/npm',
    acpArgs: [],
    installHint: 'Install Pi coding agent and pi-acp, then configure pi.',
    controlsHarnessProcess: piHarnessProcess,
    scanModelEfforts: true,
    // Older adapters publish one static thinking list instead of the current
    // model's levels.
    minimumScanAgentVersion: '0.0.34',
    versionArgs: [],
  },
  amp: {
    kind: 'amp',
    executableName: 'amp-acp',
    executableEnv: 'AMP_ACP_PATH',
    windowsBinDirectory: 'AppData/Roaming/npm',
    acpArgs: [],
    installHint: 'Install Amp and amp-acp, then run amp login.',
    controlsHarnessProcess: ampHarnessProcess,
    authenticationProbe: {
      executableName: 'amp',
      args: ['account', 'list'],
      signedOutOutput: 'No saved accounts.',
    },
    uniformEfforts: true,
    versionArgs: [],
  },
  antigravity: {
    kind: 'antigravity',
    executableName: 'agy',
    executableEnv: 'ANTIGRAVITY_PATH',
    windowsBinDirectory: 'AppData/Local/agy/bin',
    acpArgs: ['acp'],
    installHint: 'Install Antigravity CLI, then run agy login.',
    modeValues: { auto: ['default'], spec: ['plan'] },
  },
  copilot: {
    kind: 'copilot',
    executableName: 'copilot',
    executableEnv: 'COPILOT_PATH',
    windowsBinDirectory: 'AppData/Roaming/npm',
    acpArgs: ['--acp'],
    installHint: 'Install Copilot CLI, then run copilot login.',
    scanModelEfforts: true,
    modeValues: {
      auto: ['https://agentclientprotocol.com/protocol/session-modes#agent'],
      spec: ['https://agentclientprotocol.com/protocol/session-modes#plan'],
    },
  },
} as const satisfies Record<AcpHarnessKind, AcpHarness>;

export function isAcpHarnessKind(kind: ProviderKind): kind is AcpHarnessKind {
  return ACP_PROVIDER_KINDS.some((value) => value === kind);
}
