import { isRecord, PROVIDER_KINDS } from '@droidex/protocol';
import { sanitizePersistedPrWorkspace } from '../features/pull-requests/lib/prWorkspaceCwd';
import { sanitizePersistedPrBacklog } from '../features/pull-requests/lib/prBacklog';
import type {
  BrowserState,
  ModelInfo,
  ProviderKind,
  ReasoningEffort,
  VoiceNarration,
} from '@droidex/protocol';
import { isReasoningEffort } from '../lib/reasoningEffort';
import { DIFF_SCOPES, type DiffScope } from '../types/vcs';
import type { ImagePasteQuality } from '../lib/images';
import {
  SHORTCUT_DEFINITIONS,
  defaultShortcutBindings,
  parseChord,
  type ShortcutBindings,
} from '../lib/shortcuts';
import {
  persistUtilityPanels,
  sanitizeUtilityPanels,
  type UtilityPanelState,
} from '../lib/utilityPanel';
import { clampSidebarWidth } from '../lib/sidebarWidth';
import { loadPersistedBrowsers } from './persistedBrowserSnapshot';
import { getLocalStorage } from '../lib/localStorage';

export type MissionRole = 'worker' | 'validator';
export type AgentKind = 'primary' | MissionRole;
export type LiveEnterBehavior = 'steer' | 'queue';
export type DiffViewMode = 'unified' | 'split';
// Where a side chat opens when none is on screen: the utility pane or a floating window.
export type SideChatDefaultPlacement = 'docked' | 'floating';
export type MainView = 'session' | 'pull-requests' | 'automations' | 'project' | 'library';
export type LibraryView = 'grid' | 'list';

interface AgentModelConfig {
  modelId?: string;
  reasoning: ReasoningEffort;
}

export type AgentConfig = Record<MissionRole, AgentModelConfig>;

// What a new chat on a harness starts with. An unset field defers to the
// harness's own configured default; DROIDEX never writes that back to the CLI.
export interface HarnessModel {
  modelId?: string;
  reasoning?: ReasoningEffort;
  ultracode?: boolean;
}

export type HarnessModels = Record<ProviderKind, HarnessModel>;

interface PersistedUiState {
  activeAppSessionId: string | null;
  rightPanelOpen: boolean;
  utilityPanels: Record<string, UtilityPanelState>;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  sidebarProjectsCollapsed: boolean;
  specMode: boolean;
  missionControlMode: boolean;
  browsers: Record<string, BrowserState>;
  mainView?: MainView;
  activeProjectId?: string | null;
  prWorkspaceCwd?: string | null;
  prWorkspaceNumber?: number | null;
  prBacklogIds?: string[];
  revealEarlierCwds?: string[];
}

export interface PersistedUiStateSource {
  activeAppSessionId: string | null;
  rightPanelOpen: boolean;
  utilityPanels: Record<string, UtilityPanelState>;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  sidebarProjectsCollapsed: boolean;
  specMode: boolean;
  missionControlMode: boolean;
  browsers: Record<string, BrowserState>;
  mainView: MainView;
  activeProjectId: string | null;
  prWorkspaceCwd: string | null;
  prWorkspaceNumber: number | null;
  prBacklogIds: string[];
  revealEarlierCwds: string[];
}

const PROVIDERS: readonly ProviderKind[] = PROVIDER_KINDS;
const MAIN_VIEWS: readonly MainView[] = [
  'session',
  'pull-requests',
  'automations',
  'project',
  'library',
];
const isDiffScope = (value: unknown): value is DiffScope =>
  DIFF_SCOPES.some((item) => item === value);
const isMainView = (value: unknown): value is MainView => MAIN_VIEWS.some((item) => item === value);

const defaultAgentConfig: AgentConfig = {
  worker: { modelId: undefined, reasoning: 'medium' },
  validator: { modelId: undefined, reasoning: 'medium' },
};

const AGENT_CONFIG_STORAGE_KEY = 'droid-agent-config-v2';
const HARNESS_MODELS_STORAGE_KEY = 'droid-harness-models-v1';
// Global compaction model: 'current-model' means each session compacts with
// whatever model it is currently using; otherwise a specific model id is used
// for compaction across every session.
const COMPACTION_MODEL_STORAGE_KEY = 'droid-compaction-model';
const LIVE_ENTER_BEHAVIOR_STORAGE_KEY = 'droid-live-enter-behavior';
const IMAGE_PASTE_QUALITY_STORAGE_KEY = 'droid-image-paste-quality';
const DIFF_VIEW_STORAGE_KEY = 'droid-diff-view';
const LIBRARY_VIEW_STORAGE_KEY = 'droidex-library-view';
const SIDE_CHAT_PLACEMENT_STORAGE_KEY = 'droid-side-chat-placement';
const DEFAULT_VOICE_STORAGE_KEY = 'droid-default-voice';
const KNOWN_VOICES_STORAGE_KEY = 'droid-known-voices';
const NARRATION_MODE_STORAGE_KEY = 'droid-narration-mode';
const REVIEW_SCOPE_STORAGE_KEY = 'droid-review-scope';
export const WORKSPACES_STORAGE_KEY = 'droid-workspaces';
const SESSION_LAST_SEEN_STORAGE_KEY = 'droid-session-last-seen-v1';
const SHORTCUTS_STORAGE_KEY = 'droid-shortcuts-v1';
const UI_STATE_STORAGE_KEY = 'droid-ui-state-v2';

function readItem(key: string): string | null {
  try {
    return getLocalStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function readNonEmpty(key: string): string | undefined {
  const value = readItem(key);
  return value !== null && value.length > 0 ? value : undefined;
}

function readJson(key: string): unknown {
  const raw = readItem(key);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

// A failed write (quota, restricted storage) keeps the in-memory value, so the
// setting holds for this run and reverts on the next launch.
function saveItem(key: string, value: string): void {
  try {
    getLocalStorage()?.setItem(key, value);
  } catch {
    /* keep the in-memory value */
  }
}

function saveJson(key: string, value: unknown): void {
  saveItem(key, JSON.stringify(value));
}

export function loadHarnessModels(): HarnessModels {
  const models: HarnessModels = { droid: {}, claude: {}, codex: {}, devin: {}, opencode: {} };
  const parsed = readJson(HARNESS_MODELS_STORAGE_KEY);
  if (!isRecord(parsed)) return models;
  for (const provider of PROVIDERS) {
    const entry = parsed[provider];
    if (!isRecord(entry)) continue;
    if (typeof entry.modelId === 'string' && entry.modelId)
      models[provider].modelId = entry.modelId;
    if (isReasoningEffort(entry.reasoning)) models[provider].reasoning = entry.reasoning;
    if (typeof entry.ultracode === 'boolean') models[provider].ultracode = entry.ultracode;
  }
  // Ultracode used to be saved as a Claude level of its own, `ultra`, which ran
  // xhigh. Remove this when upgrades from 1.7.18 and earlier are no longer supported.
  if (models.claude.reasoning === 'ultra')
    models.claude = { ...models.claude, reasoning: 'xhigh', ultracode: true };
  return models;
}

export function saveHarnessModels(models: HarnessModels): void {
  saveJson(HARNESS_MODELS_STORAGE_KEY, models);
}

export function loadAgentConfig(): AgentConfig {
  const parsed = readJson(AGENT_CONFIG_STORAGE_KEY);
  if (!isRecord(parsed)) return defaultAgentConfig;
  return {
    worker: readAgentConfig(parsed.worker, defaultAgentConfig.worker),
    validator: readAgentConfig(parsed.validator, defaultAgentConfig.validator),
  };
}

function readAgentConfig(value: unknown, fallback: AgentModelConfig): AgentModelConfig {
  if (!isRecord(value)) return fallback;
  return {
    modelId: typeof value.modelId === 'string' && value.modelId ? value.modelId : fallback.modelId,
    reasoning: isReasoningEffort(value.reasoning) ? value.reasoning : fallback.reasoning,
  };
}

export function saveAgentConfig(config: AgentConfig): void {
  saveJson(AGENT_CONFIG_STORAGE_KEY, config);
}

export function loadCompactionModel(): string {
  return readNonEmpty(COMPACTION_MODEL_STORAGE_KEY) ?? 'current-model';
}

export function saveCompactionModel(value: string): void {
  saveItem(COMPACTION_MODEL_STORAGE_KEY, value);
}

export function loadLiveEnterBehavior(): LiveEnterBehavior {
  return readItem(LIVE_ENTER_BEHAVIOR_STORAGE_KEY) === 'queue' ? 'queue' : 'steer';
}

export function saveLiveEnterBehavior(behavior: LiveEnterBehavior): void {
  saveItem(LIVE_ENTER_BEHAVIOR_STORAGE_KEY, behavior);
}

export function loadImagePasteQuality(): ImagePasteQuality {
  const value = readItem(IMAGE_PASTE_QUALITY_STORAGE_KEY);
  return value === 'high' || value === 'compact' ? value : 'original';
}

export function saveImagePasteQuality(quality: ImagePasteQuality): void {
  saveItem(IMAGE_PASTE_QUALITY_STORAGE_KEY, quality);
}

export function loadDiffView(): DiffViewMode {
  return readItem(DIFF_VIEW_STORAGE_KEY) === 'split' ? 'split' : 'unified';
}

export function saveDiffView(mode: DiffViewMode): void {
  saveItem(DIFF_VIEW_STORAGE_KEY, mode);
}

export function loadLibraryView(): LibraryView {
  return readItem(LIBRARY_VIEW_STORAGE_KEY) === 'grid' ? 'grid' : 'list';
}

export function saveLibraryView(view: LibraryView): void {
  saveItem(LIBRARY_VIEW_STORAGE_KEY, view);
}

export function loadSideChatPlacement(): SideChatDefaultPlacement {
  return readItem(SIDE_CHAT_PLACEMENT_STORAGE_KEY) === 'floating' ? 'floating' : 'docked';
}

export function saveSideChatPlacement(placement: SideChatDefaultPlacement): void {
  saveItem(SIDE_CHAT_PLACEMENT_STORAGE_KEY, placement);
}

// Which voice speaks in voice mode. The harness publishes its own voices when a
// voice session opens; an empty value leaves the choice to it.
export function loadDefaultVoice(): string {
  return readNonEmpty(DEFAULT_VOICE_STORAGE_KEY) ?? '';
}

export function saveDefaultVoice(voice: string): void {
  saveItem(DEFAULT_VOICE_STORAGE_KEY, voice);
}

// The voices the harness last said it has. Settings has no conversation to ask,
// and the app must not offer a voice the harness would refuse, so it offers
// what it was last told and nothing until it has been told once.
export function loadKnownVoices(): string[] {
  const parsed = readJson(KNOWN_VOICES_STORAGE_KEY);
  return Array.isArray(parsed)
    ? parsed.filter((voice): voice is string => typeof voice === 'string')
    : [];
}

export function saveKnownVoices(voices: string[]): void {
  saveJson(KNOWN_VOICES_STORAGE_KEY, voices);
}

// How much of the agent's work is spoken while it runs. Brief is the default;
// only someone who asked for the running account keeps commentary.
export function loadNarrationMode(): VoiceNarration {
  return readItem(NARRATION_MODE_STORAGE_KEY) === 'commentary' ? 'commentary' : 'brief';
}

export function saveNarrationMode(mode: VoiceNarration): void {
  saveItem(NARRATION_MODE_STORAGE_KEY, mode);
}

export function loadReviewScope(): DiffScope {
  const raw = readItem(REVIEW_SCOPE_STORAGE_KEY);
  return isDiffScope(raw) ? raw : 'unstaged';
}

export function saveReviewScope(scope: DiffScope): void {
  saveItem(REVIEW_SCOPE_STORAGE_KEY, scope);
}

export function loadWorkspaceCwds(): string[] {
  const parsed = readJson(WORKSPACES_STORAGE_KEY);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
}

export function saveWorkspaceCwds(cwds: string[]): void {
  saveJson(WORKSPACES_STORAGE_KEY, cwds);
}

function sanitizeRevealEarlierCwds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(value.filter((cwd): cwd is string => typeof cwd === 'string' && cwd.length > 0)),
  ];
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function loadPersistedUiState(): Partial<PersistedUiState> {
  const parsed = readJson(UI_STATE_STORAGE_KEY);
  if (!isRecord(parsed)) return {};
  const state: Partial<PersistedUiState> = {
    ...sanitizePersistedPrWorkspace(parsed.prWorkspaceCwd, parsed.prWorkspaceNumber),
    prBacklogIds: sanitizePersistedPrBacklog(parsed.prBacklogIds),
    revealEarlierCwds: sanitizeRevealEarlierCwds(parsed.revealEarlierCwds),
    activeAppSessionId:
      typeof parsed.activeAppSessionId === 'string' ? parsed.activeAppSessionId : null,
    rightPanelOpen: optionalBoolean(parsed.rightPanelOpen),
    utilityPanels: sanitizeUtilityPanels(parsed.utilityPanels),
    sidebarCollapsed: optionalBoolean(parsed.sidebarCollapsed),
    sidebarWidth:
      typeof parsed.sidebarWidth === 'number' ? clampSidebarWidth(parsed.sidebarWidth) : undefined,
    sidebarProjectsCollapsed: optionalBoolean(parsed.sidebarProjectsCollapsed),
    specMode: optionalBoolean(parsed.specMode),
    missionControlMode: optionalBoolean(parsed.missionControlMode),
    browsers: loadPersistedBrowsers(parsed.browsers),
    mainView:
      isMainView(parsed.mainView) &&
      (parsed.mainView !== 'project' || typeof parsed.activeProjectId === 'string')
        ? parsed.mainView
        : undefined,
  };
  if (typeof parsed.activeProjectId === 'string') state.activeProjectId = parsed.activeProjectId;
  return state;
}

export function savePersistedUiState(state: PersistedUiStateSource): void {
  const snapshot: PersistedUiState = {
    activeAppSessionId: state.activeAppSessionId,
    rightPanelOpen: state.rightPanelOpen,
    utilityPanels: persistUtilityPanels(state.utilityPanels),
    sidebarCollapsed: state.sidebarCollapsed,
    sidebarWidth: state.sidebarWidth,
    sidebarProjectsCollapsed: state.sidebarProjectsCollapsed,
    specMode: state.specMode,
    missionControlMode: state.missionControlMode,
    browsers: state.browsers,
    mainView: state.mainView,
    activeProjectId: state.activeProjectId,
    prWorkspaceCwd: state.prWorkspaceCwd,
    prWorkspaceNumber: state.prWorkspaceNumber,
    prBacklogIds: state.prBacklogIds,
    revealEarlierCwds: state.revealEarlierCwds,
  };
  saveJson(UI_STATE_STORAGE_KEY, snapshot);
}

export function loadShortcutBindings(): ShortcutBindings {
  const bindings = defaultShortcutBindings();
  const parsed = readJson(SHORTCUTS_STORAGE_KEY);
  if (!isRecord(parsed)) return bindings;
  for (const { action } of SHORTCUT_DEFINITIONS) {
    const chord = parsed[action];
    // A stored chord without the primary modifier would fire on ordinary
    // typing, so a hand-edited or corrupted entry keeps the default.
    if (typeof chord === 'string' && parseChord(chord)?.meta) bindings[action] = chord;
  }
  return bindings;
}

export function saveShortcutBindings(bindings: ShortcutBindings): void {
  saveJson(SHORTCUTS_STORAGE_KEY, bindings);
}

export function loadSessionLastSeen(): Record<string, number> {
  const parsed = readJson(SESSION_LAST_SEEN_STORAGE_KEY);
  if (!isRecord(parsed)) return {};
  const out: Record<string, number> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[id] = value;
  }
  return out;
}

export function saveSessionLastSeen(map: Record<string, number>): void {
  saveJson(SESSION_LAST_SEEN_STORAGE_KEY, map);
}

export function sanitizeAgentConfig(config: AgentConfig, models: ModelInfo[]): AgentConfig {
  if (models.length === 0) return config;
  return {
    worker: sanitizeAgent(config.worker, models),
    validator: sanitizeAgent(config.validator, models),
  };
}

function sanitizeReasoning(current: ReasoningEffort, model: ModelInfo): ReasoningEffort {
  const supported = model.supportedReasoningEfforts;
  if (supported?.length) {
    return supported.includes(current) ? current : (model.defaultReasoningEffort ?? supported[0]);
  }
  return model.defaultReasoningEffort ?? current;
}

function sanitizeAgent(config: AgentModelConfig, models: ModelInfo[]): AgentModelConfig {
  if (!config.modelId) return config;
  const model = models.find((item) => item.id === config.modelId);
  if (!model) return { modelId: undefined, reasoning: config.reasoning };
  const reasoning = sanitizeReasoning(config.reasoning, model);
  return reasoning === config.reasoning ? config : { modelId: config.modelId, reasoning };
}
