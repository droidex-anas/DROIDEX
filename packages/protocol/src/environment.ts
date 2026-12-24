import type { z } from 'zod/v3';
import type {
  Autonomy,
  ContextWindowTokens,
  ReasoningEffort,
  SessionInteractionMode,
} from './sessions.js';
import type {
  droidProxyAccountSchema,
  droidProxyInstallPhaseSchema,
  droidProxyProviderKeySchema,
  droidProxyProviderStateSchema,
  droidProxyStatusSchema,
  harnessCliProviderSchema,
  harnessCliStateSchema,
  harnessInstallSourceSchema,
} from './wire/bridge.js';
import type { DroidProfile, ProviderKind, ProviderReadiness } from './providers.js';
import type { SkillInfo } from './catalog.js';

export interface ModelInfo {
  id: string;
  displayName: string;
  // The family name this row is the current version of (`opus`), where the
  // harness has one. Read through `catalogModel`, never shown.
  alias?: string;
  provider?: string;
  isCustom: boolean;
  isDefault?: boolean;
  maxContextTokens?: number;
  supportedReasoningEfforts?: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
  // Whether the harness can run this model faster for more usage. Absent while
  // the catalog has not said; only an explicit false disables the toggle.
  supportsFastMode?: boolean;
  // Whether the harness can run Ultracode on this model. Absent means the
  // harness has no such switch; false means this model or CLI cannot run it.
  supportsUltracode?: boolean;
  // What the provider says this model costs, as display text: a short tier
  // label with its one-line summary. Absent when the catalog publishes none.
  costTier?: string;
  costSummary?: string;
}

/**
 * The row a saved model id names. Chats, Projects and preferences saved before
 * the Claude catalog listed exact versions hold a family name (`opus`), which is
 * its current version, or an id with the CLI's `[1m]` suffix; Claude itself
 * reports older models under a dated id (`claude-haiku-4-5-20251001`).
 */
export function catalogModel(
  models: readonly ModelInfo[],
  modelId: string | undefined,
): ModelInfo | undefined {
  const exact = models.find((model) => model.id === modelId);
  if (exact || modelId === undefined) return exact;
  const name = modelId.replace(/(-\d{8})?(\[1m\])?$/i, '');
  return models.find((model) => model.id === name || model.alias === name);
}

export interface ProviderStatus {
  provider: ProviderKind;
  readiness: ProviderReadiness;
  version?: string;
  // Who the harness CLI is signed in as. Absent when it reports no sign-in,
  // which does not block a chat: the CLI may reach its models another way.
  accountLabel?: string;
  message?: string;
  // The model a new chat on this provider starts on when it pins none: what the
  // harness itself is configured with, so the app can name it instead of
  // calling it "Default". Absent when the harness reports none.
  defaultModelId?: string;
  // The window that default runs on when the chat picks none, for the harnesses
  // whose own default names an extended-context variant. Absent means the app
  // knows only that the provider chooses.
  defaultContextWindowTokens?: ContextWindowTokens;
  models: ModelInfo[];
  items?: SkillInfo[];
}

// The harnesses whose CLI DROIDEX runs but does not ship.
export type HarnessCliProvider = z.infer<typeof harnessCliProviderSchema>;
export type HarnessInstallSource = z.infer<typeof harnessInstallSourceSchema>;
export type HarnessCliState = z.infer<typeof harnessCliStateSchema>;

// OAuth subscription providers the DroidProxy settings page can report on.
export type DroidProxyProviderKey = z.infer<typeof droidProxyProviderKeySchema>;
export type DroidProxyInstallPhase = z.infer<typeof droidProxyInstallPhaseSchema>;
export type DroidProxyAccount = z.infer<typeof droidProxyAccountSchema>;
export type DroidProxyProviderState = z.infer<typeof droidProxyProviderStateSchema>;
export type DroidProxyStatus = z.infer<typeof droidProxyStatusSchema>;

export interface FactoryDefaultSettings {
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  compactionModel?: string;
  compactionTokenLimit?: number;
  compactionTokenLimitPerModel?: Record<string, number>;
  autonomy?: Autonomy;
  interactionMode?: SessionInteractionMode;
  specModelId?: string;
  specReasoningEffort?: ReasoningEffort;
  missionOrchestratorModelId?: string;
  missionOrchestratorReasoningEffort?: ReasoningEffort;
  workerModelId?: string;
  workerReasoningEffort?: ReasoningEffort;
  validatorModelId?: string;
  validatorReasoningEffort?: ReasoningEffort;
}

export type InstallChannel = 'script' | 'brew' | 'npm';

export interface PackageManagers {
  brew: boolean;
  npm: boolean;
  curl: boolean;
  pnpm: boolean;
}

export interface CliInfo {
  present: boolean;
  path: string;
  version?: string;
}

export interface EnvironmentReport {
  platform: NodeJS.Platform;
  arch: string;
  osVersion: string;
  node: { present: boolean; version?: string };
  cli: CliInfo;
  packageManagers: PackageManagers;
  auth: { apiKeyConfigured: boolean; loginPresent: boolean };
  availableChannels: InstallChannel[];
}

export interface ContextStatsSnapshot {
  used: number;
  remaining: number;
  limit: number;
  accuracy: 'exact' | 'estimated';
  updatedAt: string;
  breakdown?: ContextBreakdownSnapshot;
  // In-place compactions completed on this agent session; set for worker
  // snapshots (top-level sessions carry their generation on the summary instead).
  compactions?: number;
}

export interface ContextBreakdownCategory {
  name: string;
  tokens: number;
  colorKey?: string;
}

export interface ContextBreakdownSnapshot {
  modelId?: string;
  modelDisplayName?: string;
  contextBudget: number;
  usedTokens: number;
  freeTokens: number;
  categories: ContextBreakdownCategory[];
}

export interface SessionHistoryEntry {
  providerSessionId: string;
  title: string;
  cwd?: string;
  modifiedTime: number;
  createdTime: number;
  messageCount: number;
}

// One transcript line that matched a sessions.search query, shaped for the
// sidebar's result row: a snippet centered on the match plus enough context
// (author, timestamp) to recognize the conversation moment.
export interface SessionSearchMatch {
  snippet: string;
  author: 'user' | 'assistant';
  ts: number;
}

// A session whose transcript matched the query. Title matching itself happens
// renderer-side over the session list; the sidecar only reports content hits.
export interface SessionSearchResult {
  appSessionId: string;
  matches: SessionSearchMatch[];
}

export interface HistorySearchReply {
  results: SessionSearchResult[];
  indexingIncomplete: boolean;
}

export const NATIVE_IMPORT_PROVIDERS = ['claude', 'codex', 'droid', 'opencode'] as const;
export type NativeImportProvider = (typeof NATIVE_IMPORT_PROVIDERS)[number];

export interface NativeSessionCandidate {
  provider: NativeImportProvider;
  nativeSessionId: string;
  title: string;
  cwd: string;
  updatedAt: number;
  preview?: string;
  modelId?: string;
  droidProfile?: DroidProfile;
  // Set when this native session is already tracked by DROIDEX so selecting it
  // focuses the existing chat instead of creating a duplicate.
  existingAppSessionId?: string;
}

export interface NativeSessionExactLookup {
  nativeSessionId: string;
  checkedProviders: NativeImportProvider[];
}
