import ComposerDock from './composer/ComposerDock';
import { canvasIntentForDraft } from '../features/canvas/canvasChatIntent';
import {
  Suspense,
  lazy,
  startTransition,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  type CSSProperties,
  type ReactNode,
  type SetStateAction,
} from 'react';
import {
  shallowEqual,
  useStoreApi,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../hooks/useStore';
import { useSessionLive } from '../hooks/useSessionLive';
import { sameSessionExceptTelemetry } from '../lib/sessions';
import type { SessionSummary } from '@droidex/protocol';
import {
  createSession,
  interruptVisibleSession,
  updateSessionSettings,
  newClientRef,
  listSkills,
  dismissPrediction,
} from '../lib/commands';
import { returnSteersOnStop } from './transcript/restoreSteers';
import { desktopApi, pickFiles, listFiles, isDesktop, pathForFile } from '../lib/desktop';
import type { FeedbackReportRequest } from '../lib/desktopContract';
import { pathsInSequence } from '../hooks/attachmentStaging';
import type { ComposerDraftImage } from '../features/composer-drafts/composerDrafts';
import { composerDraftKey } from '../features/composer-drafts/composerDrafts';
import { useComposerDraft } from './composer/useComposerDraft';
import { useVoiceControls } from '../features/voice/VoiceProvider';
import { canUseVoice } from '../features/voice/voiceAvailability';
import { useComposerFileDrop } from '../hooks/useComposerFileDrop';
import { ComposerAttachments } from './composer/ComposerAttachments';
import { ComposerImageViewer } from './composer/ComposerImageViewer';
import { partitionImagePaths } from '../lib/localImage';
import { isDurableAttachmentPath } from '../lib/fileKind';
import { useAppUpdate } from '../lib/appUpdate';
import { activeDraftTileId } from '../features/tabs/tabNavigation';
import { activeProduct } from '../features/tabs/tabStrip';
import {
  chatWorktreeName,
  prepareChatWorkingDirectory,
  type ChatWorkingDirectoryResult,
} from '../lib/chatWorkspace';
import type { PastedText } from '../lib/pastedText';
import { promptContents } from '../lib/promptContents';
import type { QueuedPrompt } from '../lib/promptQueue';
import { removeDesignMark, returnDesignMarks, useDesignMarks } from './browser/designMarks';
import {
  claimPendingLibraryArtifacts,
  clearSentLibraryArtifacts,
  removeStagedLibraryArtifact,
  setStagedLibraryArtifactErrors,
  stageLibraryArtifacts,
  useStagedLibraryArtifacts,
} from '../features/library/stagedLibraryArtifacts';
import type { ParsedLibraryArtifactRef } from '../features/library/libraryArtifactTags';
import { draftEffortFor, resolveReasoningEffortDisplay } from '../lib/reasoningEffort';
import { displayedModelSettings } from '../lib/pendingModelSettings';
import { runsUltracode } from '../lib/ultracode';
import { FAST_MODE_HINT, offersFastMode } from '../lib/fastMode';
import { offersContextWindow } from '../lib/contextWindow';
import { compactionSettingsSnapshot } from '../lib/compactionSettings';
import { ComposerFrame } from './composer/ComposerFrame';
import { ReasoningChip } from './composer/ReasoningChip';
import { useMcpServersOffToast } from './composer/useMcpServersOffToast';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { composerTextAfterSeed, resetComposerAfterSubmit } from '../lib/composerReset';
import { chipRemovedByBackspace } from '../lib/composerChips';
import { APP_TOOLS, isAppTool, promptTools } from '../lib/appTools';
import {
  canNameSkillAfter,
  inlineSkillToken,
  namesSkillInline,
  skillsNamedInline,
  visualizeAsChip,
  VISUALIZE_SKILL,
  withoutInlineVisualize,
} from '../lib/composePrompt';
import {
  chipNamedBy,
  composerMenu,
  composerTrigger,
  menuRowKey,
  type ComposerMenu as ComposerMenuModel,
  type ComposerTrigger,
  type MenuItem,
} from './composer/menuItems';
import { catalogRowKey, mentionsForRows } from './composer/composerCatalog';
import { useComposerCatalog } from './composer/useComposerCatalog';
import { useDraftSelections } from './composer/useDraftSelections';
import { draftSessionAutonomy } from './composer/draftSessionAutonomy';
import { useComposerReferences } from './composer/useComposerReferences';
import { usePromptPrediction } from './composer/usePromptPrediction';
import { useComponentMentions } from './composer/useComponentMentions';
import { useConnectorTags } from '../features/mcp-servers/connectors/useConnectorTags';
import { useFrameMentions } from './composer/useFrameMentions';
import { useCanvasImageReferences } from './composer/useCanvasImageReferences';
import { NEW_CANVAS_KEY, oweCreatedCanvasChoice } from '../features/canvas/designSystemChoices';
import { oweCreatedCanvasSeed } from '../features/canvas/librarySeed';
import { createPromptHistorySelector } from './composer/promptHistory';
import {
  childSessionLabel,
  orderedChildSessions,
  visibleSessionCanCompact,
  visibleSessionTarget,
  type VisibleSessionTarget,
} from '../lib/childSessions';
import { Zap, SlidersHorizontal } from '@droidex/icons';
import { ComposerSendButton, StopBesideSend } from './composer/ComposerSendButton';
import { useActiveUsageLimit } from './composer/useActiveUsageLimit';
import { useQueuedPromptDelivery } from './composer/useQueuedPromptDelivery';
import { restoreQueuedPromptAttachments } from './composer/restoreQueuedPromptAttachments';
import AddMenu from './composer/AddMenu';
import { submitComposerPrompt, type SubmitMode } from './composer/submitComposerPrompt';
import type { DraftMode } from './composer/submitDraftPrompt';
import { useDraftEditing } from './composer/useDraftEditing';
import { useFocusAfterChipRemoved } from './composer/useFocusAfterChipRemoved';
import type { ComposerHandle } from './composer/ComposerEditor';
import { DraftSelections, type DraftSelection } from './composer/DraftSelections';
import ComposerMenu from './ComposerMenu';
import { useComposerSlashCommands } from './composer/useComposerSlashCommands';
import { useComposerPromptSchedule } from './composer/useComposerPromptSchedule';
import { SideChatRestoreButton } from './sidechats/SideChatRestoreButton';
import { AccountMark } from '../features/providers/AccountMark';
import { effectiveProvider } from '../features/providers/providerDraft';
import {
  PROVIDER_MARKS,
  providerDefaultModel,
  providerModelCatalog,
  providerModelSelection,
  supportsSpecMode,
} from '../features/providers/providerIdentity';
import AutonomySelector from './AutonomySelector';
import { cn } from './ui/cn';
import { Chip } from './ui/Chip';
import { Tooltip } from './ui/Tooltip';
import { Popover } from './ui/Popover';
import { LazyBoundary } from './ui/LazyBoundary';
import { AUTONOMY_LABELS, missionStartAllowed } from '../lib/autonomy';
import { isProjectLead, isProjectWorker } from '../lib/listedChats';
import {
  buildVisibleChildSettingsTarget,
  childSettingsReadinessLabel,
} from '../lib/exactChildSettings';
import InlineInteractions from './InlineInteractions';
import {
  ModelIcon,
  DroidProxyMark,
  isDroidProxyModel,
  providerOf,
  resolveModelProvider,
  shortModelName,
} from './ModelIcon';
import { StartInBar } from './environment/StartInBar';
import {
  catalogModel,
  type Autonomy,
  type SkillInfo,
  type ProviderMention,
} from '@droidex/protocol';
import { useSessionWorkingDirectory } from '../hooks/useSessionWorkingDirectory';
import type { ChildSessionInfo } from '../hooks/storeChildSession';
import { useRuntimeHealth } from '../hooks/useRuntimeHealth';
import { toast } from '../lib/toast';

// The live-markdown editor is a heavy chunk of the bundle, so it loads on
// first composer paint rather than blocking the app's initial JavaScript.
const ComposerEditor = lazy(() => import('./composer/ComposerEditor'));
const ComposerQuotes = lazy(() => import('./composer/ComposerQuotes'));
const loadSelectionMenu = () => import('./composer/SelectionMenu');
const LazySelectionMenu = lazy(loadSelectionMenu);
function preloadSelectionMenu() {
  // Preload is speculative; the boundary owns a failure when the menu opens.
  void loadSelectionMenu().catch(() => undefined);
}
const SchedulePromptPopover = lazy(() => import('../features/automations/SchedulePromptPopover'));
const QueuedPrompts = lazy(async () => ({
  default: (await import('./composer/QueuedPrompts')).QueuedPrompts,
}));
const ScheduledPrompts = lazy(() => import('../features/automations/ScheduledPrompts'));
// Usage shows only after /usage, a limit or a pace warning, so its slot is not
// part of the composer's first frame.
const UsageTabs = lazy(() =>
  import('./composer/UsageTabs').then((m) => ({ default: m.UsageTabs })),
);
// The attachment viewer and its crop tool open only from a chip click.
// The model pickers open on demand; hovering the chip starts the download so
// the first open does not wait on it.
const loadChatModelPopover = () => import('./ChatModelPopover');
const loadModelSelectorPopover = () => import('./ModelSelectorPopover');
const ChatModelPopover = lazy(loadChatModelPopover);
const ModelSelectorPopover = lazy(loadModelSelectorPopover);
const VoiceSendSlot = lazy(() => import('../features/voice/VoiceSendSlot'));
const VoiceTakeoverPopover = lazy(() => import('../features/voice/VoiceTakeoverPopover'));
const CanvasDesignSystem = lazy(() =>
  import('../features/canvas/DesignSystemPicker').then((m) => ({
    default: m.CanvasDesignSystem,
  })),
);
const VoiceOrbDock = lazy(() =>
  import('../features/voice/VoiceOrbDock').then((m) => ({ default: m.VoiceOrbDock })),
);
const VoiceComposerControls = lazy(() =>
  import('../features/voice/VoiceComposerControls').then((m) => ({
    default: m.VoiceComposerControls,
  })),
);

const NO_APP_TOOLS: SkillInfo[] = [];
// Stable identity for a closed menu, so no trigger means no new object.
const EMPTY_COMPOSER_MENU: ComposerMenuModel = { entries: [], rows: [] };

// A span of the draft a picked row is written over.
type DraftRange = Pick<ComposerTrigger, 'start' | 'end'>;

const ACCENT = 'var(--accent)';

// Where the draft sits in its field (read by liveMarkdownTheme). The + and the
// send hold the field's bottom corners in every layout, so the first send only
// closes the field up around the text.
type FieldStyle = CSSProperties &
  Record<
    | '--composer-min-height'
    | '--composer-pad'
    | '--composer-foot'
    | '--composer-lead'
    | '--composer-trail',
    string
  > &
  Partial<Record<'--composer-max-height' | '--composer-scroll-mask', string>>;
// One line and the field's padding. The + and the send centre on it at every
// text size.
const ROW_HEIGHT = 'calc(var(--line-height-prose) + 20px)';
// One line between the + and the send, growing with the draft.
const ROW_FIELD_INSETS = { leadPx: 44, trailPx: 46 };
const ROW_FIELD: FieldStyle = {
  '--composer-min-height': ROW_HEIGHT,
  '--composer-pad': '10px',
  '--composer-foot': '0px',
  '--composer-lead': `${String(ROW_FIELD_INSETS.leadPx)}px`,
  '--composer-trail': `${String(ROW_FIELD_INSETS.trailPx)}px`,
};
// A new chat's home: room for a few lines, with the + and the send under them.
const HOME_FIELD_INSETS = { leadPx: 16, trailPx: 16 };
const HOME_FIELD: FieldStyle = {
  '--composer-min-height': '112px',
  '--composer-pad': '16px',
  '--composer-foot': '40px',
  '--composer-lead': `${String(HOME_FIELD_INSETS.leadPx)}px`,
  '--composer-trail': `${String(HOME_FIELD_INSETS.trailPx)}px`,
};
// Under attachments: the draft takes the full width, with the + and the send
// under it.
const STACKED_FIELD: FieldStyle = {
  ...HOME_FIELD,
  '--composer-min-height': '0px',
  '--composer-pad': '10px',
  '--composer-foot': '36px',
};
// A phone's composer is the stacked field everywhere, its draft capped at five
// lines (plus the padding above and below, and the foot) before it scrolls.
const PHONE_FIELD: FieldStyle = {
  ...STACKED_FIELD,
  '--composer-max-height': 'calc(var(--line-height-prose) * 5 + 56px)',
  // Scrolled text fades through the padding above and below it, not cut at the edge.
  '--composer-scroll-mask':
    'linear-gradient(to bottom, transparent, black 10px, black calc(100% - 10px), transparent)',
};
// The asks and the queue above a phone's field: at most this share of the
// visible height (--app-height, kept above the keyboard).
const INLINE_STACK_PHONE_STYLE: CSSProperties = {
  maxHeight: 'calc(var(--app-height, 100dvh) * 0.45)',
};
// Two actions take more of the row than the send does: voice's mute and
// hang-up, or on touch a running turn's Stop beside Send.
const TWO_ACTION_ROW_FIELD_INSETS = { ...ROW_FIELD_INSETS, trailPx: 84 };
const TWO_ACTION_ROW_FIELD: FieldStyle = {
  ...ROW_FIELD,
  '--composer-trail': `${String(TWO_ACTION_ROW_FIELD_INSETS.trailPx)}px`,
};
// The editor's own padding until its chunk loads, so the placeholder sits where the draft will.
const FIELD_FALLBACK_STYLE: CSSProperties = {
  minHeight: 'var(--composer-min-height)',
  padding:
    'var(--composer-pad) var(--composer-trail) calc(var(--composer-pad) + var(--composer-foot)) var(--composer-lead)',
};
/** Whether this is the live Design composer, never a background tile's (spec §4). */
function isDesignComposer(state: AppState, appSessionId: string | null): boolean {
  return activeProduct(state) === 'design' && appSessionId === state.activeAppSessionId;
}

export function shouldStopTurnStarting({
  isLive,
  startingTargetKey,
  visibleTargetKey,
  pendingClientRef,
  pendingWasRegistered,
  pendingCompose,
  lastCreatedSessionRequest,
}: {
  isLive: boolean;
  startingTargetKey: string | null;
  visibleTargetKey: string;
  pendingClientRef: string | null;
  pendingWasRegistered: boolean;
  pendingCompose: Partial<Record<string, unknown>>;
  lastCreatedSessionRequest: { clientRef: string; appSessionId: string } | null;
}): boolean {
  const pendingSettled =
    pendingClientRef !== null &&
    pendingWasRegistered &&
    pendingCompose[pendingClientRef] === undefined;
  const createdSessionActivated =
    pendingSettled &&
    lastCreatedSessionRequest?.clientRef === pendingClientRef &&
    visibleTargetKey === `primary:${lastCreatedSessionRequest.appSessionId}`;
  return (
    isLive ||
    (startingTargetKey !== null &&
      startingTargetKey !== visibleTargetKey &&
      !createdSessionActivated) ||
    (pendingSettled && !createdSessionActivated)
  );
}

// A dialog the user asks for, so its code loads when they do. Declared here
// rather than with the app's other lazy surfaces, which import the composer.
const LazyFeedbackModal = lazy(async () => {
  const module = await import('./FeedbackModal');
  return { default: module.FeedbackModal };
});

type SessionBasket = Record<string, unknown> & {
  activeSession: SessionSummary | null | undefined;
};

// The composer reads everything about its session except the per-reading token
// telemetry, so the session compares telemetry-blind: usage readings alone
// must not re-render one of the heaviest components in the app.
function shallowEqualExceptSession(left: SessionBasket, right: SessionBasket): boolean {
  if (Object.is(left, right)) return true;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((name) =>
    name === 'activeSession'
      ? sameSessionExceptTelemetry(left.activeSession, right.activeSession)
      : Object.is(left[name], right[name]),
  );
}

function idsOf(items: readonly { id: string }[]): string {
  return items.map(({ id }) => id).join();
}

const childIndexCache = new WeakMap<Record<string, ChildSessionInfo>, Map<string, number>>();

function childIndexLookup(childSessions: Record<string, ChildSessionInfo>): Map<string, number> {
  const cached = childIndexCache.get(childSessions);
  if (cached) return cached;
  const lookup = new Map(
    orderedChildSessions(Object.values(childSessions)).map((childSession, index) => [
      childSession.childSessionId,
      index,
    ]),
  );
  childIndexCache.set(childSessions, lookup);
  return lookup;
}

const FORMAT_SHORTCUTS: Partial<Record<string, 'bold' | 'italic' | 'inlineCode'>> = {
  b: 'bold',
  i: 'italic',
  e: 'inlineCode',
};

function consumeKeyEvent(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

function isInsideEditableTableCell(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.isContentEditable &&
    target.closest('.cm-md-tableframe') !== null
  );
}

function resolveVisibleTargetKey(
  visibleTarget: ReturnType<typeof visibleSessionTarget>,
  activeAppSessionId: string | undefined,
  missionControlMode: boolean,
): string {
  if (visibleTarget.kind === 'child') {
    return `child:${visibleTarget.parentAppSessionId}:${visibleTarget.childSessionId}`;
  }
  if (activeAppSessionId) return `primary:${activeAppSessionId}`;
  return missionControlMode ? 'mission-draft' : 'chat-draft';
}

function resolvePromptPlaceholder(options: {
  missionPreview: boolean;
  hasActiveSession: boolean;
  hasTargetChild: boolean;
  isSpecMode: boolean;
  designComposer: boolean;
  placeholder: string | undefined;
  phone: boolean;
}): string {
  if (options.missionPreview) {
    if (!options.hasActiveSession) return 'Describe the mission objective…';
    return options.hasTargetChild
      ? 'Steer the selected child session…'
      : 'Direct the orchestrator…';
  }
  // A phone's line has no room for the menu hint, and no keyboard to type it.
  if (options.isSpecMode)
    return options.phone ? 'Describe what to build…' : 'Describe what to build in spec mode...';
  if (options.placeholder !== undefined) return options.placeholder;
  if (options.designComposer) return 'Describe a change to the design…';
  const menuHint = options.phone ? '' : '  (/ for skills, @ for files)';
  return `What would you like to work on?${menuHint}`;
}

function resolveSendButtonTitle(appUpdateInstalling: boolean, runtimeReady: boolean): string {
  if (appUpdateInstalling) return 'Installing DROIDEX update';
  return runtimeReady ? 'This child transcript is read-only' : 'Agent runtime is unavailable';
}

// An autonomy the user cannot change from this composer, shown in place of the picker.
function ReadOnlyAutonomy({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <Tooltip label={tooltip}>
      <span className="flex h-control-sm shrink-0 items-center px-2.5 text-label text-muted">
        {label}
      </span>
    </Tooltip>
  );
}

function resolveModelPickerTitle(
  childSettingsTarget: ReturnType<typeof buildVisibleChildSettingsTarget>,
  missionPreview: boolean,
  modelLabel: string,
): string {
  if (childSettingsTarget) {
    return `${childSettingsTarget.label} · ${childSettingsReadinessLabel(childSettingsTarget.readiness)}`;
  }
  return missionPreview
    ? 'Configure orchestrator / worker / validator models'
    : `Model: ${modelLabel}`;
}

// eslint-disable-next-line react-refresh/only-export-components -- focused selector unit tests exercise this pure ordering contract
export function selectedChildIndex(
  appSessionId: string | null,
  selectedChild: AppState['selectedChild'],
  childSessions: Record<string, ChildSessionInfo> | undefined,
): number {
  if (!appSessionId || selectedChild?.parentAppSessionId !== appSessionId) return -1;
  if (!childSessions?.[selectedChild.childSessionId]) return -1;
  return childIndexLookup(childSessions).get(selectedChild.childSessionId) ?? -1;
}

interface Recall {
  index: number;
  text: string;
  textIds: string;
  draft: { text: string; pastedTexts: readonly PastedText[] };
}

export default function PromptInput({
  appSessionId,
  draftTileId = null,
  rightInset = false,
  compact = false,
  placeholder,
  designTools,
  modelControl,
  centered = false,
}: {
  // The chat this composer writes into; null drafts a new chat.
  appSessionId: string | null;
  /** Durable tile identity for a new-chat draft; split panes pass their own. */
  draftTileId?: string | null;
  rightInset?: boolean;
  compact?: boolean;
  /** Replaces the chat prompt's placeholder, for a surface that asks its own question. */
  placeholder?: string;
  /** Controls a Design surface adds to the Design composer's row, after the design system. */
  designTools?: ReactNode;
  /** Takes the model chip's place, for a chat whose harness and model another owner picks, such as a Project's lead. */
  modelControl?: ReactNode;
  /** The composer stands mid-page with room below it, so its pickers open downward. */
  centered?: boolean;
}) {
  const dispatch = useStoreDispatch();
  const { downloading: appUpdateInstalling, installResult: appUpdateInstallResult } =
    useAppUpdate();
  const runtimeReady = useRuntimeHealth().canRunAgents;
  const runtimeActionsBlocked = appUpdateInstalling || !runtimeReady;
  const turnStartingClientRef = useRef<string | null>(null);
  const voiceAwaiting = useRef<{ clientRef: string; registered: boolean } | null>(null);
  const state = useStoreSelector(
    (current) => ({
      activeSession: appSessionId ? current.sessions[appSessionId] : null,
      activeDraftTileId: appSessionId ? null : activeDraftTileId(current),
      agentConfig: current.agentConfig,
      harnessModel:
        current.harnessModels[
          (appSessionId ? current.sessions[appSessionId] : null)?.provider ??
            effectiveProvider(current.draftProvider, current.providerStatuses)
        ],
      targetChildIndex: selectedChildIndex(
        appSessionId,
        current.selectedChild,
        appSessionId ? current.childSessions[appSessionId] : undefined,
      ),
      compactionModel: current.compactionModel,
      compactionTokenLimit: current.compactionTokenLimit,
      compactionTokenLimitPerModel: current.compactionTokenLimitPerModel,
      // A split tab mounts a composer per tile, and each takes its own chat's
      // seeds, oldest first. The draft's composer takes those of its tile.
      composerSeed:
        current.composerSeeds.find((seed) =>
          appSessionId
            ? seed.appSessionId === appSessionId
            : seed.draftTileId !== null && seed.draftTileId === activeDraftTileId(current),
        ) ?? null,
      designComposer: isDesignComposer(current, appSessionId),
      defaultAutonomy: current.defaultAutonomy,
      draftAutonomy: current.draftAutonomy,
      draftChat: current.draftChat,
      draftContextWindowTokens: current.draftContextWindowTokens,
      draftFastMode: current.draftFastMode,
      draftProvider: current.draftProvider,
      providerStatuses: current.providerStatuses,
      imagePasteQuality: current.imagePasteQuality,
      lastCreatedSessionRequest:
        current.lastCreatedSessionRequest?.clientRef === turnStartingClientRef.current ||
        current.lastCreatedSessionRequest?.clientRef === voiceAwaiting.current?.clientRef
          ? current.lastCreatedSessionRequest
          : null,
      liveEnterBehavior: current.liveEnterBehavior,
      missionControlMode: current.missionControlMode,
      models: current.models,
      pendingAutonomy: appSessionId ? current.pendingAutonomy[appSessionId] : undefined,
      pendingActiveModelUpdate: appSessionId
        ? current.pendingModelUpdates[appSessionId]
        : undefined,
      // The whole map, and only while this composer awaits its own request: a
      // registration and its failure can commit in one render, which a pending flag misses.
      pendingComposeWhileWaiting:
        turnStartingClientRef.current !== null || voiceAwaiting.current !== null
          ? current.pendingCompose
          : null,
      promptQueue: appSessionId ? current.promptQueue[appSessionId] : undefined,
      openQuestions: appSessionId ? (current.pendingQuestions[appSessionId]?.length ?? 0) : 0,
      questionPending: Boolean(
        appSessionId &&
        current.pendingQuestions[appSessionId]?.some((asked) => !asked.whileWorking),
      ),
      skills: current.skills,
      skillsProviderSessionId: current.skillsProviderSessionId,
      specMode: current.specMode,
    }),
    shallowEqualExceptSession,
  );
  const store = useStoreApi();
  const resolvedDraftTileId = draftTileId ?? state.activeDraftTileId;
  const draftKey = composerDraftKey(appSessionId, resolvedDraftTileId);
  if (!draftKey) throw new Error('A new-chat composer needs its draft tile');
  const composerDraft = useComposerDraft(draftKey, state.imagePasteQuality);
  const {
    input,
    setInput,
    pastedTexts,
    replacePastedTexts,
    attachedFiles,
    attachedFileItems,
    attachPath,
    removeAttachedPath,
    appendAttachedPaths,
    activeSkills,
    setActiveSkills,
    visualizeSelected,
    setVisualizeSelected,
    imageAttachments,
    fileAttachments,
  } = composerDraft;
  const [caret, setCaret] = useState(0);
  // Shell-style prompt history, by draft: nothing while composing, otherwise an
  // index into promptHistory and the draft ArrowDown past the newest restores.
  const [recalls, setRecalls] = useState<Record<string, Recall | undefined>>({});
  const setRecalled = useCallback(
    (recall?: Recall) => {
      setRecalls((current) => ({ ...current, [draftKey]: recall }));
    },
    [draftKey],
  );
  // Changed since, here or in another pane, a recalled prompt is a draft of its own.
  const lastRecall = recalls[draftKey];
  const recalled =
    lastRecall?.text === input && lastRecall.textIds === idsOf(pastedTexts)
      ? lastRecall
      : undefined;
  const [modelsOpen, setModelsOpen] = useState(false);
  const { phone, touch } = useViewportLayout();
  // The picker is code-split, so it opens in a transition: React finishes its
  // first render before the layer shows, rather than painting an empty layer
  // and holding the content back for Suspense's 300ms reveal throttle.
  const showModels = (open: SetStateAction<boolean>) => {
    startTransition(() => {
      setModelsOpen(open);
    });
  };
  const modelChipRef = useRef<HTMLButtonElement>(null);
  const modelControlsRef = useRef<HTMLDivElement>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const [activeRowKey, setActiveRowKey] = useState<string | null>(null);
  // Scheduling lives in the draft's right-click menu; its popover opens from the
  // send button, where the prompt would otherwise go.
  const scheduleAnchorRef = useRef<HTMLDivElement>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [filesCwd, setFilesCwd] = useState<string | null>(null);
  const canvasImages = useCanvasImageReferences(appSessionId);
  const clearCanvasImages = canvasImages.clear;
  const takeIntakeSeq = composerDraft.takeIntakeSeq;
  const addImageBlob = imageAttachments.addBlob;
  const addFileBlob = fileAttachments.addBlob;
  const importCanvasImageFile = canvasImages.importFile;
  // One entry point for pasted and dropped files: images always get a staged
  // copy (the fidelity pipeline encodes them); other files attach by reference
  // when the OS hands us a real path, and fall back to a temp copy when the
  // clipboard only carries bytes. One intake sequence is shared across all three
  // stores so a mixed paste keeps its original order at send time.
  const addComposerFiles = useCallback(
    (dropped: File[]) => {
      for (const file of dropped) {
        const seq = takeIntakeSeq();
        if (file.type.startsWith('image/')) {
          addImageBlob(file, seq);
          importCanvasImageFile(file, seq);
          continue;
        }
        const existing = pathForFile(file);
        if (existing) attachPath(existing, seq);
        else addFileBlob(file, seq);
      }
    },
    [addImageBlob, addFileBlob, importCanvasImageFile, attachPath, takeIntakeSeq],
  );
  const removeImage = (image: ComposerDraftImage) => {
    imageAttachments.remove(image.id);
    canvasImages.remove([image.sequence]);
  };
  // No discard: the file was written for an already-composed prompt,
  // and the attachments store sweeps it.
  const fileDrop = useComposerFileDrop(addComposerFiles);
  const [viewedImage, setViewedImage] = useState<string | null>(null);
  const [feedbackReport, setFeedbackReport] = useState<FeedbackReportRequest | null>(null);
  const {
    items: draftSelections,
    indentPx: selectionsIndent,
    setIndentPx: setSelectionsIndent,
  } = useDraftSelections({
    activeSkills,
    setActiveSkills,
    visualizeSelected,
    setVisualizeSelected,
  });
  // Marks picked in this chat's browser, which go out with the next prompt.
  // Their chips lead the row, so Backspace takes them last.
  const designMarks = useDesignMarks(state.activeSession?.appSessionId);
  const libraryArtifacts = useStagedLibraryArtifacts(draftKey);
  useEffect(() => {
    if (!appSessionId) {
      claimPendingLibraryArtifacts(draftKey);
    }
  }, [appSessionId, draftKey]);

  // Skills and plugins live on the draft's first line; attachments keep their own
  // rows above it. Backspace at the start of the draft takes the first line's
  // selections off, and on an empty draft goes on up through the attachments.
  const chipCount =
    pastedTexts.length +
    attachedFiles.length +
    imageAttachments.images.length +
    fileAttachments.files.length +
    designMarks.length +
    libraryArtifacts.length;
  const removeLastAttachment = () => {
    const { images, files: documents } = partitionImagePaths(attachedFiles);
    const removal = chipRemovedByBackspace({
      pastedTextIds: pastedTexts.map((pasted) => pasted.id),
      pastedImageIds: imageAttachments.images.map((image) => image.id),
      pastedFileIds: fileAttachments.files.map((file) => file.id),
      imagePaths: images,
      documentPaths: documents,
    });
    if (removal === null) {
      const lastMark = designMarks.at(-1);
      if (lastMark && state.activeSession) {
        removeDesignMark(state.activeSession.appSessionId, lastMark.anchor.id);
        return;
      }
      const lastArtifact = libraryArtifacts.at(-1);
      if (lastArtifact) {
        removeStagedLibraryArtifact(draftKey, lastArtifact.artifact.id);
      }
      return;
    }
    switch (removal.chip) {
      case 'pastedText':
        composerDraft.removePastedText(removal.id);
        return;
      case 'attachment':
        removeAttachedPath(removal.path);
        return;
      case 'pastedImage': {
        const image = imageAttachments.images.find((staged) => staged.id === removal.id);
        if (image) removeImage(image);
        return;
      }
      case 'pastedFile':
        fileAttachments.remove(removal.id);
        return;
    }
  };
  const [sendHintOpen, setSendHintOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [turnStarting, setTurnStarting] = useState(false);
  const editorRef = useRef<ComposerHandle>(null);
  const editorCardRef = useRef<HTMLDivElement>(null);
  // Flips once the lazy editor mounts, so a caret queued for it is applied.
  const [editorReady, setEditorReady] = useState(false);
  const submittingRef = useRef(false);
  const turnStartingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnStartingTargetKeyRef = useRef<string | null>(null);
  const turnStartingPendingRegisteredRef = useRef(false);
  const pendingCaret = useRef<number | null>(null);
  const consumedComposerSeedId = useRef<number | null>(null);
  // The draft a seed that goes out at once makes, sent once it is the draft.
  const seedToSend = useRef<string | null>(null);
  // A seed that came while a submit was going out, or a seed was about to be
  // sent, waits for it to settle, so it is not added to that prompt's text.
  // The count moves as it settles.
  const seedWaiting = useRef(false);
  const [submitSettled, setSubmitSettled] = useState(0);

  const activeSession = state.activeSession;
  // A Project hands its chats tools of its own.
  const appTools = activeSession?.projectTools ? NO_APP_TOOLS : APP_TOOLS;
  const primaryIsLive = useSessionLive(appSessionId);
  const usageLimit = useActiveUsageLimit(activeSession?.usageLimit, primaryIsLive);
  useMcpServersOffToast(activeSession?.failedMcpServers);

  // A stored pick this build cannot run falls back to Droid, and the chip shows
  // the fallback rather than a selection the picker would render as disabled.
  const draftProvider = effectiveProvider(state.draftProvider, state.providerStatuses);
  // Mission Control and compaction are Droid's own subsystems, and only some
  // providers can plan. A chat hides the controls its provider cannot work.
  const composerProvider = activeSession?.provider ?? draftProvider;
  const droidComposer = composerProvider === 'droid';
  const specComposer = supportsSpecMode(composerProvider);
  // For an existing chat session the mode is whatever the session actually is
  // (so a chat reopened in spec mode shows Spec); only fall back to the global
  // compose flag while drafting a brand-new chat.
  const isSpecMode =
    specComposer && activeSession?.sessionPurpose !== 'mission-control'
      ? activeSession?.interactionMode === 'spec' || (!activeSession && state.specMode)
      : false;
  const visibleTarget: VisibleSessionTarget = useStoreSelector(
    (current) =>
      visibleSessionTarget(
        activeSession?.appSessionId,
        current.selectedChild,
        current.childSessions,
        current.childAccess,
      ),
    shallowEqual,
  );
  const visibleTargetRef = useRef(visibleTarget);
  visibleTargetRef.current = visibleTarget;
  const targetChild = visibleTarget.kind === 'child' ? visibleTarget.child : undefined;
  const targetChildSessionId = targetChild?.childSessionId ?? null;
  // Side-chat answers and canvas frames go with the session's own next prompt,
  // never a child's.
  const references = useComposerReferences(appSessionId, targetChildSessionId !== null);
  const { sideChatReplies } = references;
  const composerSelections: DraftSelection[] =
    references.chips.length > 0 ? [...draftSelections, ...references.chips] : draftSelections;
  const selectPromptHistory = useMemo(
    () => createPromptHistorySelector(activeSession?.appSessionId ?? null),
    [activeSession?.appSessionId],
  );
  const promptHistory = useStoreSelector(selectPromptHistory);
  const primaryWorkingDirectory = useSessionWorkingDirectory(activeSession);
  const childWorkingDirectory = useSessionWorkingDirectory(
    targetChild ? activeSession : null,
    targetChildSessionId ?? undefined,
  );
  const workingDirectory = targetChild ? childWorkingDirectory : primaryWorkingDirectory;
  const childSettingsTarget = buildVisibleChildSettingsTarget(
    visibleTarget,
    targetChild
      ? childSessionLabel(targetChild, Math.max(0, state.targetChildIndex))
      : 'Child session',
  );
  const childActionsEnabled = visibleTarget.kind !== 'child' || visibleTarget.canSend;
  const primaryActionsEnabled = visibleSessionCanCompact(visibleTarget);
  const compactionSettingsInput = {
    compactionTokenLimitPerModel: state.compactionTokenLimitPerModel,
    compactionTokenLimit: state.compactionTokenLimit,
  };
  const isLive = visibleTarget.kind === 'child' ? visibleTarget.canInterrupt : primaryIsLive;
  const visibleTargetKey = resolveVisibleTargetKey(
    visibleTarget,
    activeSession?.appSessionId,
    state.missionControlMode,
  );
  const visibleTargetKeyRef = useRef(visibleTargetKey);
  useLayoutEffect(() => {
    visibleTargetKeyRef.current = visibleTargetKey;
  });
  const stopTurnStarting = useCallback(() => {
    if (turnStartingTimerRef.current) {
      clearTimeout(turnStartingTimerRef.current);
      turnStartingTimerRef.current = null;
    }
    turnStartingTargetKeyRef.current = null;
    turnStartingClientRef.current = null;
    turnStartingPendingRegisteredRef.current = false;
    setTurnStarting(false);
  }, []);
  const startTurnStarting = useCallback(
    (clientRef?: string) => {
      if (turnStartingTimerRef.current) clearTimeout(turnStartingTimerRef.current);
      turnStartingTimerRef.current = null;
      turnStartingTargetKeyRef.current = visibleTargetKey;
      turnStartingClientRef.current = clientRef ?? null;
      turnStartingPendingRegisteredRef.current = false;
      setTurnStarting(true);
    },
    [visibleTargetKey],
  );
  const armTurnStartingTimeout = useCallback(() => {
    if (turnStartingTargetKeyRef.current === null) return;
    if (turnStartingTimerRef.current) clearTimeout(turnStartingTimerRef.current);
    // This is only a final fallback for a command that never produces a live
    // or explicit failure event. Baseline preparation is intentionally outside
    // this window because large repositories can take longer than a minute.
    turnStartingTimerRef.current = setTimeout(() => {
      turnStartingTimerRef.current = null;
      turnStartingTargetKeyRef.current = null;
      turnStartingClientRef.current = null;
      turnStartingPendingRegisteredRef.current = false;
      setTurnStarting(false);
    }, 60_000);
  }, []);

  const cwd = activeSession?.cwd ?? state.draftChat?.cwd ?? null;
  const skillsProviderSessionId = activeSession?.providerSessionId ?? null;
  const pendingSkillsRequest = useRef<{
    providerSessionId: string | null;
    requestedAt: number;
  } | null>(null);

  const { slashCommands, openSideChat, findFastCommand, fastMode } = useComposerSlashCommands({
    appSessionId,
    activeSessionId: activeSession?.appSessionId ?? null,
    canToggleSessionSpec: activeSession?.sessionPurpose !== 'mission-control',
    composerProvider,
    isSpecMode,
    primaryActionsEnabled,
    selectVisualize: () => {
      pickVisualize(trigger ?? caretRange());
    },
    openFeedbackReport: (category) => {
      setFeedbackReport({ category, description: '' });
    },
    openModels: () => {
      showModels(true);
    },
    openUsage: () => {
      setUsageOpen(true);
    },
  });

  // Typing, and every edit that behaves like typing, leaves history recall.
  const editDraft = (text: string) => {
    setInput(text);
    setRecalled();
  };
  const addPastedText = (text: string) => {
    composerDraft.addPastedTexts([{ text: text.replace(/\r\n?/g, '\n') }]);
    setRecalled();
  };
  const caretTrigger = useMemo(() => composerTrigger(input, caret), [input, caret]);
  // A token that is the writer's own word, not a request for the menu: a path
  // they pasted, or one they closed the menu on. It holds while the word stands.
  const [ownWord, setOwnWord] = useState<{ start: number; word: string } | null>(null);
  const ownWordStands = ownWord !== null && input.startsWith(ownWord.word, ownWord.start);
  const trigger = ownWordStands && caretTrigger?.start === ownWord.start ? null : caretTrigger;
  useEffect(() => {
    if (!ownWordStands) setOwnWord(null);
  }, [ownWordStands]);
  const keepAsWord = (text: string, { start, end }: ComposerTrigger) => {
    setOwnWord({ start, word: text.slice(start, end) });
  };
  const keepPastedSlash = (text: string, from: number, to: number) => {
    const pasted = composerTrigger(text, to);
    if (pasted?.kind === 'slash' && pasted.start >= from) keepAsWord(text, pasted);
  };
  const draftEditing = useDraftEditing({
    input,
    editDraft,
    onPasted: keepPastedSlash,
    onPasteLongText: addPastedText,
    editorRef,
  });
  useFocusAfterChipRemoved(editorRef, draftKey, chipCount);

  // Writes @N at the caret, so the prompt can say which mark it means.
  const insertMarkReference = (number: number | undefined) => {
    const editor = editorRef.current;
    if (number === undefined || !editor) return;
    const before = input.slice(0, editor.selection().start);
    editor.insert(`${before && !/\s$/.test(before) ? ' ' : ''}@${String(number)} `);
  };

  const { applyFormat } = draftEditing;

  const frameMentions = useFrameMentions(
    appSessionId,
    references.canvasKey,
    trigger?.kind === 'file',
  );
  const componentMentions = useComponentMentions(
    appSessionId,
    references.canvasKey,
    trigger?.kind === 'file',
  );

  useEffect(() => {
    if (
      turnStarting &&
      shouldStopTurnStarting({
        isLive,
        startingTargetKey: turnStartingTargetKeyRef.current,
        visibleTargetKey,
        pendingClientRef: turnStartingClientRef.current,
        pendingWasRegistered: turnStartingPendingRegisteredRef.current,
        pendingCompose: store.getState().pendingCompose,
        lastCreatedSessionRequest: state.lastCreatedSessionRequest,
      })
    ) {
      stopTurnStarting();
    }
  }, [
    isLive,
    state.lastCreatedSessionRequest,
    state.pendingComposeWhileWaiting,
    store,
    stopTurnStarting,
    turnStarting,
    visibleTargetKey,
  ]);

  useEffect(
    () => () => {
      if (turnStartingTimerRef.current) clearTimeout(turnStartingTimerRef.current);
    },
    [],
  );

  const { catalog, invocableSkills, harnessCommands } = useComposerCatalog({
    provider: composerProvider,
    providerSessionId: skillsProviderSessionId,
    skills: state.skills,
    skillsProviderSessionId: state.skillsProviderSessionId,
    providerStatuses: state.providerStatuses,
  });
  const connectors = useConnectorTags(
    composerProvider,
    appSessionId,
    !(activeSession && isProjectLead(activeSession)) && (trigger?.kind === 'file' || addMenuOpen),
  );
  // The skills this prompt invokes: the ones staged as chips, then the ones
  // named mid-sentence, which the draft's own text holds.
  const invokedSkills = useMemo(() => {
    const staged = new Set(activeSkills.map(catalogRowKey));
    const inline = skillsNamedInline(input, invocableSkills).filter(
      (skill) => !staged.has(catalogRowKey(skill)),
    );
    return inline.length > 0 ? [...activeSkills, ...inline] : activeSkills;
  }, [activeSkills, input, invocableSkills]);
  const visualizeInline = namesSkillInline(input, VISUALIZE_SKILL.name);

  // Droid publishes its skills only when asked, so `/` and the plus menu ask.
  // The CLI harnesses publish theirs with their probe status and with their
  // session, so opening a menu on one of them stays a read of what the
  // renderer already holds.
  const listsSkills = trigger?.kind === 'slash' || addMenuOpen;
  useEffect(() => {
    if (!listsSkills || composerProvider !== 'droid') {
      pendingSkillsRequest.current = null;
      return;
    }
    if (state.skillsProviderSessionId === skillsProviderSessionId) {
      pendingSkillsRequest.current = null;
      return;
    }
    const pending = pendingSkillsRequest.current;
    const now = Date.now();
    if (pending?.providerSessionId === skillsProviderSessionId && now - pending.requestedAt < 2_000)
      return;
    pendingSkillsRequest.current = {
      providerSessionId: skillsProviderSessionId,
      requestedAt: now,
    };
    listSkills(activeSession?.providerSessionId);
  }, [
    activeSession?.providerSessionId,
    composerProvider,
    listsSkills,
    skillsProviderSessionId,
    state.skillsProviderSessionId,
    trigger?.query,
    trigger?.start,
  ]);

  const menu = useMemo(
    () =>
      trigger
        ? composerMenu(trigger, {
            commands: slashCommands,
            catalog,
            appTools,
            connectors,
            files,
            frames: frameMentions.frames,
            components: componentMentions.components,
          })
        : EMPTY_COMPOSER_MENU,
    [
      trigger,
      files,
      catalog,
      appTools,
      connectors,
      slashCommands,
      frameMentions.frames,
      componentMentions.components,
    ],
  );

  const menuOpen = !!trigger && menu.rows.length > 0;
  // What the draft already carries, so those rows read as staged.
  const stagedRowKeys = useMemo(
    () =>
      new Set([
        ...invokedSkills.map((item) => menuRowKey({ type: 'catalog', item })),
        ...attachedFiles.map((path) => menuRowKey({ type: 'file', path })),
        ...frameMentions.taggedRowKeys,
        ...componentMentions.taggedRowKeys,
      ]),
    [invokedSkills, attachedFiles, frameMentions.taggedRowKeys, componentMentions.taggedRowKeys],
  );
  // The highlight follows the row rather than its position, so a row landing
  // while the menu is open never moves it. No row named means the first one.
  const activeRow = menu.rows.findIndex((row) => menuRowKey(row) === activeRowKey);
  const activeIndex = activeRow < 0 ? 0 : activeRow;
  const activeKey = menu.rows.length > 0 ? menuRowKey(menu.rows[activeIndex]) : null;

  // Lazy-load files when an @-trigger is active and cwd changed.
  useEffect(() => {
    if (trigger?.kind !== 'file' || !cwd) return;
    if (filesCwd === cwd) return;
    let cancelled = false;
    void listFiles(cwd).then((list) => {
      if (!cancelled) {
        setFiles(list);
        setFilesCwd(cwd);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [trigger, cwd, filesCwd]);

  // A new query is a new list; anything else leaves the highlight where it is.
  useEffect(() => {
    setActiveRowKey(null);
  }, [trigger?.kind, trigger?.query]);

  // A draft can still change harness. A skill, plugin or app staged from the
  // previous harness's catalog means nothing to the new one, so it comes off
  // with it rather than travelling as words the harness cannot resolve.
  useEffect(() => {
    const stays = (row: SkillInfo) => row.provider === composerProvider || isAppTool(row);
    if (activeSkills.every(stays)) return;
    setActiveSkills((prev) => prev.filter(stays));
  }, [activeSkills, composerProvider, setActiveSkills]);

  // Canvas imports and viewers are transient to the conversation shown.
  useLayoutEffect(() => {
    setViewedImage(null);
    clearCanvasImages();
  }, [draftKey, clearCanvasImages]);

  // Welcome-screen suggestion cards and saved notes seed the composer through
  // the store so those surfaces and this input stay decoupled. The pendingCaret
  // effect below focuses the field and moves the caret to the end of the text.
  const composerSeed = state.composerSeed;
  const restoreRef = useRef<((prompt: QueuedPrompt) => void) | null>(null);
  useEffect(() => {
    if (!composerSeed || consumedComposerSeedId.current === composerSeed.id) return;
    if (submittingRef.current || seedToSend.current !== null) {
      seedWaiting.current = true;
      return;
    }
    consumedComposerSeedId.current = composerSeed.id;
    setRecalled();
    // A prompt taken back comes back whole: its chips and replies too.
    if (composerSeed.prompt) {
      restoreRef.current?.(composerSeed.prompt);
      dispatch({ type: 'CONSUME_COMPOSER_SEED', id: composerSeed.id });
      return;
    }
    // Notes and suggestion cards append to an in-progress draft. A surface
    // that explicitly starts a fresh chat can replace stale mounted input.
    const text = composerTextAfterSeed(
      input,
      composerSeed.text,
      composerSeed.replace || input === composerSeed.inPlaceOf,
    );
    setInput(text);
    if (composerSeed.focus) {
      // The caret effect waits for new text, and the same line pressed twice brings none.
      if (text === input && editorRef.current) editorRef.current.focus();
      else pendingCaret.current = text.length;
    }
    seedToSend.current = composerSeed.send ? text : null;
    setVisualizeSelected(false);
    // Consume the seed so a later remount (e.g. toggling Mission Control, which
    // unmounts this input) does not re-apply stale text over the user's edits,
    // and guard by seed id so a double-invoked effect cannot duplicate the text.
    dispatch({ type: 'CONSUME_COMPOSER_SEED', id: composerSeed.id });
  }, [composerSeed, input, dispatch, setRecalled, setVisualizeSelected, submitSettled]);

  // Restore the caret after a programmatic replacement. The editor syncs the
  // new text in its own effect (child effects run first), so by the time this
  // runs the caret can land inside the replaced text; the editor reports the
  // new position back through onCaret.
  useEffect(() => {
    const editor = editorRef.current;
    const pos = pendingCaret.current;
    if (!editor || pos === null) return;
    pendingCaret.current = null;
    editor.focus();
    editor.select(pos, pos);
  }, [input, editorReady]);

  const missionPreview =
    droidComposer &&
    (activeSession ? activeSession.sessionPurpose === 'mission-control' : state.missionControlMode);
  const designComposer = state.designComposer;
  const draftAutonomy: Autonomy = draftSessionAutonomy({
    design: designComposer,
    override: state.draftAutonomy,
    appDefault: state.defaultAutonomy,
  });
  // The Design composer keeps only the autonomy control of a chat that is
  // not at High yet, so the user can still raise it.
  const showsAutonomy =
    !designComposer ||
    (activeSession !== null &&
      (state.pendingAutonomy?.autonomy ?? activeSession.autonomy) !== 'high');
  const [missionAutonomyGateOpen, setMissionAutonomyGateOpen] = useState(false);
  // The gate's premise is gone once the draft is at High (e.g. raised through
  // the selector while the gate is showing).
  useEffect(() => {
    if (missionAutonomyGateOpen && missionStartAllowed(draftAutonomy))
      setMissionAutonomyGateOpen(false);
  }, [missionAutonomyGateOpen, draftAutonomy]);

  // A single chat carries its own model/reasoning; only fall back to the global
  // default while composing a brand-new chat that has no session yet.
  const chatScoped = !missionPreview && !!activeSession;
  const chatModelSettings = activeSession
    ? displayedModelSettings(activeSession, state.pendingActiveModelUpdate)
    : undefined;
  const composerModels = providerModelCatalog(
    composerProvider,
    state.models,
    state.providerStatuses,
  );
  const harnessModel = state.harnessModel;
  // Catalog validation applies to draft preferences, never to saved chat settings.
  const primaryModelId = chatScoped
    ? chatModelSettings?.modelId
    : providerModelSelection(
        composerProvider,
        harnessModel.modelId,
        composerModels,
        state.providerStatuses,
      );
  const selectedModel = catalogModel(composerModels, primaryModelId);
  // With no model of its own a chat runs on its harness's configured default, so
  // the chip stands for that model rather than for the idea of one: it takes
  // both its name and its vendor mark from the same entry.
  const providerDefault = providerDefaultModel(
    composerProvider,
    composerModels,
    state.providerStatuses,
  );
  const chipModel = primaryModelId ? selectedModel : providerDefault;
  const selectedModelLabel = primaryModelId
    ? (selectedModel?.displayName ?? primaryModelId)
    : (providerDefault?.displayName ?? 'Default model');
  // The chip's own model decides whether its harness offers reasoning at all,
  // whichever provider it belongs to: one that publishes no efforts shows none
  // on the chip and is created with none. That is the provider default when
  // nothing is pinned, the same model the chip's icon and label already use.
  const draftReasoning = resolveReasoningEffortDisplay(
    draftEffortFor(chipModel, harnessModel.reasoning),
    chipModel,
  );
  const primaryReasoning = chatScoped
    ? resolveReasoningEffortDisplay(chatModelSettings?.reasoningEffort, chipModel)
    : draftReasoning;
  // The one model selection a new chat is created with. Built from the
  // validated id so no path can send a model the chat's provider never
  // published. Where a chat picks its window the id goes as it was saved, since
  // an old `[1m]` suffix is that pick and only the sidecar turns it into one.
  const draftModelSettings = {
    ...(primaryModelId
      ? { modelId: offersContextWindow(composerProvider) ? harnessModel.modelId : primaryModelId }
      : {}),
    ...(draftReasoning ? { reasoningEffort: draftReasoning } : {}),
    ...(harnessModel.ultracode ? { ultracode: true } : {}),
    // A preference chosen on another harness stays behind when the draft
    // moves: the harness it is created on may not offer it.
    ...(state.draftFastMode && offersFastMode(composerProvider) ? { fastMode: true } : {}),
    ...(state.draftContextWindowTokens !== null && offersContextWindow(composerProvider)
      ? { contextWindowTokens: state.draftContextWindowTokens }
      : {}),
  };

  // Writes `replacement` over part of the draft, a space apart from a word
  // before it, and puts the caret after it.
  const replaceDraft = ({ start, end }: DraftRange, replacement: string) => {
    const before = input.slice(0, start);
    const lead = before === '' || /\s$/.test(before) ? '' : ' ';
    const rest = input.slice(end);
    // A replacement that ends in a space takes the place of one already there.
    const after = replacement.endsWith(' ') && rest.startsWith(' ') ? rest.slice(1) : rest;
    pendingCaret.current = before.length + lead.length + replacement.length;
    setInput(before + lead + replacement + after);
  };

  const replaceTrigger = (replacement: string) => {
    if (trigger) replaceDraft(trigger, replacement);
  };

  const addFile = (path: string) => {
    attachPath(path, takeIntakeSeq());
    replaceTrigger('');
  };

  // Plus button: native multi-file picker in the desktop app; in a plain
  // browser there is no dialog, so drop an @ trigger to open the file menu.
  const handleAttachFiles = async () => {
    if (!isDesktop()) {
      const next = input.length === 0 || input.endsWith(' ') ? `${input}@` : `${input} @`;
      setInput(next);
      pendingCaret.current = next.length;
      return;
    }
    const paths = await pickFiles();
    if (paths.length > 0) {
      appendAttachedPaths(paths);
    }
  };

  const caretRange = (): DraftRange => {
    const caretAt = editorRef.current?.selection().end ?? input.length;
    return { start: caretAt, end: caretAt };
  };

  // A pick made after other words stays where it was written, as its name in
  // inline code that the draft draws as its chip, so the agent reads which part
  // of the prompt it is for. False when no words come before it, or where the
  // name would be part of a code block.
  const nameInPlace = (name: string, range: DraftRange): boolean => {
    const before = input.slice(0, range.start);
    if (before.trim() === '' || !canNameSkillAfter(before)) return false;
    replaceDraft(range, `${inlineSkillToken(name)} `);
    return true;
  };

  const pickVisualize = (range: DraftRange) => {
    const picked = visualizeSelected || visualizeInline;
    if (!picked && nameInPlace(VISUALIZE_SKILL.name, range)) return;
    if (!picked) setVisualizeSelected(true);
    if (range.end > range.start) replaceDraft(range, '');
  };

  const toggleVisualize = () => {
    if (visualizeSelected) setVisualizeSelected(false);
    else if (visualizeInline) setInput(withoutInlineVisualize(input));
    else pickVisualize(caretRange());
  };

  // A skill, plugin or app the next prompt carries, picked over `range` of the
  // draft: the typed `/` or `@` token, or the caret for the plus menu. A
  // harness command is words: it takes its arguments from what follows, so it
  // lands in the draft and the send button stays the only thing that starts a
  // turn. A skill named in place is held by the text alone, and deleting its
  // chip drops it. Where the harness takes the skill's own file, one that shares
  // its name with another is staged instead, which keeps the one picked.
  // Anything else is staged as a chip at the start of the draft.
  const runCatalogRow = (row: SkillInfo, range: DraftRange) => {
    if (row.kind === 'command') {
      replaceDraft(range, `/${row.name} `);
      return;
    }
    const nameIsEnough =
      mentionsForRows(composerProvider, [row]).length === 0 ||
      invocableSkills.filter((skill) => skill.name === row.name).length === 1;
    if (row.kind === 'skill' && nameIsEnough && nameInPlace(row.name, range)) {
      setActiveSkills((prev) => prev.filter((skill) => skill.filePath !== row.filePath));
      return;
    }
    setActiveSkills((prev) =>
      prev.some((s) => s.filePath === row.filePath) ? prev : [...prev, row],
    );
    if (range.end > range.start) replaceDraft(range, '');
  };

  const runMenuItem = (item: MenuItem) => {
    if (item.type === 'command') {
      replaceTrigger('');
      item.command.run();
    } else if (item.type === 'catalog') {
      if (trigger) runCatalogRow(item.item, trigger);
    } else if (item.type === 'frame') {
      frameMentions.tag(item.frame);
      replaceTrigger('');
    } else if (item.type === 'component') {
      componentMentions.tag(item.entry);
      replaceTrigger('');
    } else addFile(item.path);
  };

  const stagedFilesInIntakeOrder = () => attachedFileItems;

  const prepareDraftCwd = async (
    dir: string,
    clientRef: string,
    title: string,
  ): Promise<ChatWorkingDirectoryResult> => {
    const draft = state.draftChat;
    const result = await prepareChatWorkingDirectory(dir, {
      executionMode: draft?.executionMode ?? 'local',
      base: draft?.branch,
      name: chatWorktreeName(title, clientRef),
    });
    if (result.ok) return result;

    toast.error(result.message ?? 'Could not create the chat worktree');
    return result;
  };

  const settleSubmit = () => {
    submittingRef.current = false;
    if (!seedWaiting.current) return;
    seedWaiting.current = false;
    setSubmitSettled((count) => count + 1);
  };

  const draftModeForSubmit = (autonomyOverride?: Autonomy): DraftMode => {
    if (missionPreview) {
      return {
        kind: 'mission',
        agents: state.agentConfig,
        autonomy: autonomyOverride ?? draftAutonomy,
        openAutonomyGate: () => {
          setMissionAutonomyGateOpen(true);
        },
      };
    }
    return { kind: 'chat', interactionMode: isSpecMode ? 'spec' : 'auto' };
  };

  // Re-entry guard: submit still awaits in-flight image encodes before the
  // input is cleared, so a second Enter during that window would resend.
  const handleSubmit = async (mode: SubmitMode = 'queue', autonomyOverride?: Autonomy) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    // Only a send without a chat creates one, so only it needs a place held.
    const originHoldId = activeSession ? null : holdComposeOrigin();
    try {
      await submitComposerPrompt({
        mode,
        runtimeReady,
        provider: composerProvider,
        harnessCommands,
        draft: {
          input,
          isTyped: editorRef.current?.isTyped() ?? false,
          pastedTexts,
          clearPastedTexts: composerDraft.clearSentPastedTexts,
          visualizeSelected,
          activeSkills: invokedSkills,
          invocableSkills,
          revision: composerDraft.revision,
          clearTextAndHistory: () => {
            setInput('');
            setRecalled();
          },
          resetHistory: () => {
            setRecalled();
          },
          reset: composerDraft.resetSubmittedDraft,
        },
        attachments: {
          intakeSequence: composerDraft.intakeSequence,
          stagedFiles: stagedFilesInIntakeOrder,
          images: imageAttachments,
          documents: fileAttachments,
          canvasImages,
          libraryArtifacts: {
            items: libraryArtifacts,
            clearSent: (sent) => {
              clearSentLibraryArtifacts(draftKey, sent);
            },
            markMissing: (errors) => {
              setStagedLibraryArtifactErrors(draftKey, errors);
            },
          },
          closeViewers: () => {
            setViewedImage(null);
          },
        },
        references,
        destination: activeSession
          ? {
              appSessionId: activeSession.appSessionId,
              visibleTarget,
              readVisibleTarget: () => visibleTargetRef.current,
              workingDirectory,
              isLive,
            }
          : {
              appSessionId: null,
              originHoldId,
              options: {
                cwd: state.draftChat?.cwd,
                mode: draftModeForSubmit(autonomyOverride),
                compactionModel: state.compactionModel,
                compactionSettingsInput,
                draftAutonomy,
                draftProvider,
                draftModelSettings,
                prepareDraftCwd,
              },
            },
        turnStarting: {
          start: startTurnStarting,
          stop: stopTurnStarting,
          armTimeout: armTurnStartingTimeout,
          trackPending: (clientRef) => {
            if (turnStartingClientRef.current === clientRef)
              turnStartingPendingRegisteredRef.current = true;
          },
        },
        commands: {
          openUsage: () => {
            setUsageOpen(true);
          },
          runFastCommand: (text) => {
            const command = findFastCommand(text);
            if (!command) return false;
            command.run();
            return true;
          },
          openFeedback: setFeedbackReport,
          openSideChat,
        },
        dispatch,
        getState: store.getState,
      });
    } finally {
      if (originHoldId) dispatch({ type: 'RELEASE_COMPOSE_ORIGIN', holdId: originHoldId });
      settleSubmit();
    }
  };

  // The browser's prompt box sends through here, as the composer's own prompt.
  // Consuming its seed left any child of this chat, so it waits for the render
  // that shows the chat itself as the target.
  useEffect(() => {
    if (seedToSend.current !== input || targetChildSessionId) return;
    seedToSend.current = null;
    void handleSubmit();
  });

  // The chat a send creates opens in the place it was sent from, even if the
  // user switches tabs while attachments settle or the folder is prepared. The
  // store forgets that place if its tile closes first.
  const holdComposeOrigin = () => {
    const holdId = crypto.randomUUID();
    dispatch({ type: 'HOLD_COMPOSE_ORIGIN', holdId });
    return holdId;
  };

  const primaryScheduleTarget =
    activeSession && visibleTarget.kind === 'primary'
      ? { appSessionId: activeSession.appSessionId }
      : null;
  const promptSchedule = useComposerPromptSchedule({
    target: primaryScheduleTarget,
    visibleTargetKey,
    visibleTargetKeyRef,
    beginSave: () => {
      if (submittingRef.current) throw new Error('A prompt is already being saved or sent.');
      const revision = composerDraft.revision();
      const intakeCutoff = composerDraft.intakeSequence();
      const attachedPaths = stagedFilesInIntakeOrder();
      submittingRef.current = true;
      return {
        draft: {
          input,
          pastedTexts,
          libraryFileCount: libraryArtifacts.length,
          visualizeSelected,
          activeSkills: invokedSkills,
          provider: composerProvider,
          isFastCommand: findFastCommand(input.trim()) !== undefined,
        },
        whenReady: async () => {
          const [images, documents] = await Promise.all([
            imageAttachments.whenReady(intakeCutoff),
            fileAttachments.whenReady(intakeCutoff),
          ]);
          const ownedItems = [...documents, ...images];
          return [pathsInSequence([...attachedPaths, ...ownedItems]), pathsInSequence(ownedItems)];
        },
        resetIfUntouched: () => {
          composerDraft.clearSentPastedTexts(pastedTexts);
          resetComposerAfterSubmit({
            draftUntouched: composerDraft.revision() === revision,
            clearImages: () => {
              imageAttachments.clearReady(intakeCutoff);
              fileAttachments.clearReady(intakeCutoff);
              setViewedImage(null);
            },
            resetDraft: () => {
              composerDraft.resetSubmittedDraft();
              setRecalled();
            },
          });
        },
        settle: settleSubmit,
      };
    },
  });

  const queue: QueuedPrompt[] = state.promptQueue ?? [];
  const queueEditInFlight = useRef(new Set<string>());

  useQueuedPromptDelivery({
    appSessionId: activeSession?.appSessionId ?? null,
    cwd: primaryWorkingDirectory,
    isLive: primaryIsLive,
    hasQueuedPrompt: queue.length > 0,
    usageLimited: usageLimit !== undefined,
    appUpdateInstalling,
    appUpdateInstallResult,
  });

  // A skill a returned prompt names mid-sentence comes back there, in its text,
  // rather than as a chip as well.
  const chipsBeside = (text: string, rows: SkillInfo[]) => {
    const inline = skillsNamedInline(
      text,
      rows.filter((row) => row.kind === 'skill'),
    );
    return rows.filter((row) => !inline.includes(row));
  };

  const addToDraft = (text: string) => {
    if (text) setInput((current) => (current.trim() ? `${current}\n\n${text}` : text));
  };
  // A returned prompt's Library files come back as the chips they were. One
  // saved without them, such as a steer read back after a reload, still names
  // them and their versions in its text.
  const returnLibraryArtifacts = (
    p: QueuedPrompt,
    artifacts: readonly ParsedLibraryArtifactRef[],
  ) => {
    if (p.libraryArtifacts) {
      stageLibraryArtifacts(draftKey, p.libraryArtifacts);
      return;
    }
    if (artifacts.length === 0) return;
    void import('../features/library/restageLibraryArtifacts')
      .then((module) => module.restageLibraryArtifacts(draftKey, artifacts))
      .catch(() => toast.error('The Library files on that prompt could not be attached again.'));
  };

  // A prompt taken back, from the queue or as a steer, joins whatever the
  // composer holds instead of replacing it, so nothing being written is lost.
  const returnPromptToComposer = (p: QueuedPrompt) => {
    if (!activeSession) return;
    if (recalled) {
      setInput(recalled.draft.text);
      replacePastedTexts(recalled.draft.pastedTexts);
    }
    // Everything the draft shows as chips is taken out of the sent text.
    const { pastedTexts, artifacts, text: sent } = promptContents(p.text);
    const { text: words, tools } = promptTools(sent);
    const text = visualizeAsChip(words);
    addToDraft(text);
    composerDraft.addPastedTexts(pastedTexts);
    returnLibraryArtifacts(p, artifacts);
    appendAttachedPaths(p.files);
    // Without saved rows, a returned prompt's skills and catalog mentions still
    // bring their chips back, a mention by its full identity.
    const rowKeys = new Set(p.rowKeys);
    const mentionKey = (mention: ProviderMention) =>
      `${mention.kind}:${mention.name}:${mention.path ?? ''}`;
    const mentioned = new Set(p.mentions?.map(mentionKey));
    const added = chipsBeside(text, [
      ...tools,
      ...(rowKeys.size > 0
        ? catalog.filter((row) => rowKeys.has(catalogRowKey(row)))
        : [
            ...invocableSkills.filter((skill) => p.skills.includes(skill.name)),
            ...catalog.filter((row) => {
              const mention = mentionsForRows(composerProvider, [row]).at(0);
              return mention !== undefined && mentioned.has(mentionKey(mention));
            }),
          ]),
    ]);
    setActiveSkills((current) => [
      ...new Map([...current, ...added].map((row) => [catalogRowKey(row), row])).values(),
    ]);
    if (p.design) returnDesignMarks(activeSession.appSessionId, p.design.references);
    references.restore(p);
    requestAnimationFrame(() => editorRef.current?.focus());
  };

  const editQueuedInComposer = (p: QueuedPrompt) => {
    if (!activeSession) return;
    const appSessionId = activeSession.appSessionId;
    // A seed waits out a send that is under way, so it never joins that prompt.
    const moveToComposer = () => {
      dispatch({ type: 'SEED_COMPOSER', appSessionId, text: p.text, focus: true, prompt: p });
      dispatch({ type: 'REMOVE_QUEUED_PROMPT', appSessionId, id: p.id });
    };
    if (!p.files.some(isDurableAttachmentPath)) {
      moveToComposer();
      return;
    }
    if (queueEditInFlight.current.has(p.id)) return;
    const api = desktopApi();
    if (!api) {
      toast.error('That queued prompt could not be edited. It is still in the queue.');
      return;
    }
    queueEditInFlight.current.add(p.id);
    void (async () => {
      try {
        const restored = await restoreQueuedPromptAttachments({
          appSessionId,
          prompt: p,
          api,
          readState: store.getState,
        });
        if (restored !== 'ready') return;
        moveToComposer();
      } catch (error: unknown) {
        console.warn('[PromptInput] Could not restore queued prompt attachments:', error);
        toast.error('That queued prompt could not be edited. It is still in the queue.');
      } finally {
        queueEditInFlight.current.delete(p.id);
      }
    })();
  };

  // The seed effect above runs before this declaration in source order, so it
  // reaches the restore through a ref.
  restoreRef.current = returnPromptToComposer;

  const reorderQueue = (from: number, to: number) => {
    if (activeSession)
      dispatch({ type: 'REORDER_QUEUE', appSessionId: activeSession.appSessionId, from, to });
  };

  const removeQueued = (id: string) => {
    if (!activeSession || queueEditInFlight.current.has(id)) return;
    const prompt = state.promptQueue?.find((candidate) => candidate.id === id);
    const ownedPaths = (prompt?.files ?? []).filter(isDurableAttachmentPath);
    if (ownedPaths.length > 0) {
      // Queue pins exist only until their prompt is sent. Older paired laptops
      // may not know releaseAttachments; deletion must still work there.
      const api = desktopApi();
      if (api)
        void api.releaseAttachments(ownedPaths).catch((error: unknown) => {
          console.warn('[PromptInput] Could not release queued prompt attachments:', error);
        });
    }
    dispatch({ type: 'REMOVE_QUEUED_PROMPT', appSessionId: activeSession.appSessionId, id });
  };

  const caretAtStart = () => {
    const selection = editorRef.current?.selection();
    return selection ? selection.start === 0 && selection.end === 0 : false;
  };

  const handleMenuKeyDown = (e: KeyboardEvent): boolean => {
    const moveHighlight = (delta: number) => {
      const count = menu.rows.length;
      setActiveRowKey(menuRowKey(menu.rows[(activeIndex + delta + count) % count]));
    };
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      consumeKeyEvent(e);
      moveHighlight(e.key === 'ArrowDown' ? 1 : -1);
      return true;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      consumeKeyEvent(e);
      runMenuItem(menu.rows[activeIndex]);
      return true;
    }
    const namedChip = e.key === ' ' && trigger ? chipNamedBy(trigger, menu) : null;
    if (namedChip) {
      consumeKeyEvent(e);
      runMenuItem(namedChip);
      return true;
    }
    if (e.key === 'Escape') {
      consumeKeyEvent(e);
      if (trigger) keepAsWord(input, trigger);
      return true;
    }
    return false;
  };

  // Tab takes the predicted prompt into the draft, Escape waves it away. Any
  // other key, Shift+Tab included, does what it always does.
  const handlePredictionKeyDown = (e: KeyboardEvent): boolean => {
    if (!prediction || !appSessionId || e.isComposing) return false;
    if (e.shiftKey || e.metaKey || e.altKey || e.ctrlKey) return false;
    if (e.key === 'Escape') dismissPrediction(appSessionId);
    else if (e.key === 'Tab') {
      editDraft(prediction);
      pendingCaret.current = prediction.length;
    } else return false;
    consumeKeyEvent(e);
    return true;
  };

  // Shell-style history recall. ArrowUp starts only from the top of the field
  // (so it doesn't hijack caret movement in a multi-line draft); once in
  // history, arrows step through past prompts and ArrowDown exits at the draft.
  const handleHistoryKeyDown = (e: KeyboardEvent): boolean => {
    if (e.shiftKey || e.metaKey || e.altKey || e.ctrlKey) return false;
    const draft = recalled?.draft ?? { text: input, pastedTexts };
    const recall = (index: number) => {
      const isPast = index < promptHistory.length;
      const prompt = isPast ? promptContents(promptHistory[index]) : draft;
      setInput(prompt.text);
      const textIds = idsOf(replacePastedTexts(prompt.pastedTexts));
      setRecalled(isPast ? { index, text: prompt.text, textIds, draft } : undefined);
      pendingCaret.current = prompt.text.length;
    };
    if (e.key === 'ArrowUp' && promptHistory.length > 0) {
      if (!recalled && !caretAtStart()) return false;
      consumeKeyEvent(e);
      // A chat out of view may have let go of its oldest prompts.
      recall(Math.max(0, Math.min(recalled?.index ?? Infinity, promptHistory.length) - 1));
      return true;
    }
    if (e.key === 'ArrowDown' && recalled) {
      consumeKeyEvent(e);
      recall(recalled.index + 1);
      return true;
    }
    return false;
  };

  // Capture-phase keydown from the editor: consuming a key here (prevent +
  // stop propagation) keeps the editor's own keymap from also seeing it.
  const handleKeyDown = (e: KeyboardEvent) => {
    // A key pressed inside a rendered table's cell belongs to that cell. The
    // composer sees it first (it listens in the capture phase), so without this
    // Enter would send the draft mid-edit and ArrowUp would swap it for a past
    // prompt while the writer is typing in a column.
    if (isInsideEditableTableCell(e.target)) {
      if ((e.metaKey || e.ctrlKey) && FORMAT_SHORTCUTS[e.key.toLowerCase()] !== undefined) {
        consumeKeyEvent(e);
      }
      return;
    }
    if (menuOpen && handleMenuKeyDown(e)) return;
    if (handlePredictionKeyDown(e)) return;
    if (e.key === 'Backspace' && caretAtStart()) {
      const lastSelection = composerSelections.at(-1);
      if (lastSelection || (input === '' && chipCount > 0)) {
        consumeKeyEvent(e);
        if (lastSelection) lastSelection.onRemove();
        else removeLastAttachment();
        return;
      }
    }
    // Draft formatting shortcuts belong to the draft while focused rather than
    // bubbling to window-level shortcuts (which deliberately leave Cmd+B alone).
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      const format = FORMAT_SHORTCUTS[e.key.toLowerCase()];
      if (format) {
        consumeKeyEvent(e);
        applyFormat(format);
        return;
      }
    }
    if (handleHistoryKeyDown(e)) return;
    // Shift+Enter and Alt+Enter break the line instead of sending; both fall
    // through to the editor's newline binding, which continues a list or quote.
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      consumeKeyEvent(e);
      const enterMode: SubmitMode = state.liveEnterBehavior;
      const otherMode: SubmitMode = enterMode === 'steer' ? 'queue' : 'steer';
      void handleSubmit(e.metaKey || e.ctrlKey ? otherMode : enterMode);
    }
  };

  // Files attached as paths (the @ menu, the picker, or a queued prompt brought
  // back for editing) show as thumbnails when they are displayable images, so a
  // pasted image looks the same before queueing and after reopening it.
  const { images: attachedImagePaths, files: attachedDocumentPaths } =
    partitionImagePaths(attachedFiles);
  // The "Start in" repo/worktree/branch row only applies while drafting a brand
  // new chat; it renders as the top section of the composer card.
  const showStartIn = !activeSession && !missionPreview && (!!cwd || designComposer);
  const enterSteers = state.liveEnterBehavior === 'steer';
  const promptPlaceholder = resolvePromptPlaceholder({
    missionPreview,
    hasActiveSession: Boolean(activeSession),
    hasTargetChild: targetChildSessionId !== null,
    isSpecMode,
    designComposer,
    phone,
    placeholder,
  });
  const hasContent =
    input.trim().length > 0 ||
    pastedTexts.length > 0 ||
    visualizeSelected ||
    activeSkills.length > 0 ||
    attachedFiles.length > 0 ||
    fileAttachments.files.length > 0 ||
    imageAttachments.images.length > 0 ||
    libraryArtifacts.length > 0 ||
    sideChatReplies.length > 0;
  const prediction = usePromptPrediction(appSessionId, {
    drafting: input !== '' || chipCount > 0 || composerSelections.length > 0 || hasContent,
    free: !primaryIsLive && !menuOpen && !addMenuOpen && targetChildSessionId === null,
  });
  // The app's one conversation, which may belong to another chat entirely. The
  // orb is offered only where this chat's harness can hold a conversation and
  // none is running anywhere; the chat that owns one gets its controls instead.
  const voice = useVoiceControls();
  const voiceHere = voice.view === 'dock';
  const voiceCoversComposer = voice.view === 'full';
  const canStartVoice = canUseVoice(composerProvider) && !voiceHere;
  // The chat currently being talked to, when it is not this one.
  const voiceRunningOn = useStoreSelector((state) => {
    const owner =
      voice.view !== 'off' && voice.appSessionId ? state.sessions[voice.appSessionId] : undefined;
    return owner ? owner.title : null;
  });
  const [takeoverOpen, setTakeoverOpen] = useState(false);
  const voiceSlotRef = useRef<HTMLDivElement>(null);
  // A chat started by voice has no prompt to create it with, so the orb creates
  // the chat first and opens the conversation once that chat, and no other,
  // arrives. `registered` marks the point where the wait can be read from the
  // store, which is what tells an abandoned create from one still being
  // prepared.
  // The orb: talk to the chat that is open, or start one and talk to that. A
  // chat created this way opens with no prompt, so the first request is the
  // spoken one.
  const startHere = () => {
    if (activeSession) {
      voice.openOn(activeSession.appSessionId);
      return;
    }
    if (voiceAwaiting.current) return;
    const clientRef = newClientRef();
    voiceAwaiting.current = { clientRef, registered: false };
    const draftAtStart = store.getState().draftChat;
    const originHoldId = holdComposeOrigin();
    void (async () => {
      // Named for now by when it started; the first thing said in it renames it.
      const placeholder = `Voice chat ${new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })}`;
      const preparation = await prepareDraftCwd(draftAtStart?.cwd ?? '', clientRef, placeholder);
      if (!preparation.ok) {
        voiceAwaiting.current = null;
        return;
      }
      // A chat only takes focus when the renderer is waiting for it, and the
      // conversation can only open on the chat that is on screen. There is no
      // prompt to wait for here, so the wait is registered empty.
      dispatch({
        type: 'SET_PENDING_COMPOSE',
        clientRef,
        text: '',
        skills: [],
        files: [],
        originHoldId,
        canvas: draftAtStart?.canvas,
      });
      if (voiceAwaiting.current?.clientRef === clientRef) voiceAwaiting.current.registered = true;
      if (references.canvasKey === NEW_CANVAS_KEY) {
        oweCreatedCanvasChoice(clientRef);
        oweCreatedCanvasSeed(clientRef);
      }
      createSession({
        clientRef,
        cwd: preparation.path,
        title: placeholder,
        goal: '',
        canvas: canvasIntentForDraft(draftAtStart?.canvas ?? null, '', clientRef),
        sessionPurpose: 'chat',
        provider: draftProvider,
        interactionMode: isSpecMode ? 'spec' : 'auto',
        autonomy: draftAutonomy,
        ...draftModelSettings,
        compactionModel:
          state.compactionModel === 'current-model' ? undefined : state.compactionModel,
        ...compactionSettingsSnapshot(compactionSettingsInput),
      });
    })()
      .catch(() => {
        // The chat was never created, so nothing is being waited for and the
        // orb works again. The failure itself is reported by the command that
        // raised it.
        voiceAwaiting.current = null;
      })
      .finally(() => {
        dispatch({ type: 'RELEASE_COMPOSE_ORIGIN', holdId: originHoldId });
      });
  };

  const startVoice = () => {
    // One conversation at a time: the one that is running is ended by asking,
    // never by starting another on top of it.
    if (voiceRunningOn) {
      setTakeoverOpen(true);
      return;
    }
    startHere();
  };

  // The chat the orb asked for has arrived and is on screen: open the
  // conversation on it. A create that never landed releases the wait instead,
  // so the next chat the user opens is not talked to by accident.
  useEffect(() => {
    const waiting = voiceAwaiting.current;
    if (!waiting) return;
    const created = state.lastCreatedSessionRequest;
    if (created?.clientRef === waiting.clientRef) {
      if (activeSession?.appSessionId !== created.appSessionId) return;
      voiceAwaiting.current = null;
      voice.openOn(created.appSessionId, { nameFromSpeech: true });
      return;
    }
    if (waiting.registered && !state.pendingComposeWhileWaiting?.[waiting.clientRef]) {
      voiceAwaiting.current = null;
    }
  }, [activeSession, state.lastCreatedSessionRequest, state.pendingComposeWhileWaiting, voice]);

  // A question the agent stopped for covers the field. Once any question settles,
  // the card that held focus is gone, so the caret comes back here unless the
  // user has moved elsewhere.
  const questionCoversField = state.questionPending && !voiceCoversComposer;
  const openQuestions = voiceCoversComposer ? 0 : state.openQuestions;
  const previousQuestions = useRef(openQuestions);
  useEffect(() => {
    const settled = openQuestions < previousQuestions.current && !questionCoversField;
    previousQuestions.current = openQuestions;
    if (settled && document.activeElement === document.body) editorRef.current?.focus();
  }, [openQuestions, questionCoversField]);

  const showSendAction = !canStartVoice || hasContent || isLive || turnStarting;
  // The hint's host swaps (send, stop, spinner) as a turn starts and ends; clear
  // the state with it so the hint never reopens without a hover or focus.
  useEffect(() => {
    setSendHintOpen(false);
  }, [isLive, turnStarting]);

  const sendButton = (
    <ComposerSendButton
      parked={!showSendAction}
      starting={turnStarting}
      live={isLive}
      hasContent={hasContent}
      disabled={!childActionsEnabled || runtimeActionsBlocked}
      title={resolveSendButtonTitle(appUpdateInstalling, runtimeReady)}
      enterSteers={enterSteers}
      hintOpen={sendHintOpen}
      touch={touch}
      onHintOpenChange={setSendHintOpen}
      onSend={() => void handleSubmit(enterSteers ? 'steer' : 'queue')}
      onSubmitMode={(mode) => void handleSubmit(mode)}
      onStop={() => {
        if (!activeSession) return;
        if (!targetChildSessionId)
          returnSteersOnStop(dispatch, activeSession.appSessionId, activeSession.pendingSteers);
        interruptVisibleSession(activeSession.appSessionId, targetChildSessionId);
      }}
    />
  );

  // The side the composer's pickers open on: toward the room it has.
  const pickerSide = centered ? 'bottom' : 'top';
  // Mission Control picks a model per role and an exact child its own, each
  // with its effort beside it, so neither has the chat's reasoning chip.
  const editsRoles = missionPreview || childSettingsTarget !== undefined;
  // Quotes stand on their own line above a one-line draft; everything else
  // attached opens the field up.
  const hasTiles = chipCount > pastedTexts.filter((pasted) => pasted.quoted).length;
  // On touch a running turn's Stop stays beside a draft's Send.
  const stopBesideSend = touch && isLive && hasContent && !turnStarting && !voiceHere;
  // Two actions at the send's end leave the phone's chips less of the row.
  const actionsWide = stopBesideSend || voiceHere;
  let fieldStyle = ROW_FIELD;
  let fieldInsets = ROW_FIELD_INSETS;
  if (phone) {
    fieldStyle = PHONE_FIELD;
    fieldInsets = HOME_FIELD_INSETS;
  } else if (centered) {
    fieldStyle = HOME_FIELD;
    fieldInsets = HOME_FIELD_INSETS;
  } else if (hasTiles) {
    fieldStyle = STACKED_FIELD;
    fieldInsets = HOME_FIELD_INSETS;
  } else if (voiceHere || stopBesideSend) {
    fieldStyle = TWO_ACTION_ROW_FIELD;
    fieldInsets = TWO_ACTION_ROW_FIELD_INSETS;
  }

  // Autonomy: read-only for a targeted child and for a Project worker, whose
  // Project sets it; live control for an open session, draft override before a
  // session exists.
  const autonomyControl = (() => {
    if (targetChild) {
      return (
        <ReadOnlyAutonomy
          label={targetChild.autonomy ? AUTONOMY_LABELS[targetChild.autonomy] : 'Provider managed'}
          tooltip={
            targetChild.autonomy
              ? `Child session autonomy: ${AUTONOMY_LABELS[targetChild.autonomy]}`
              : 'Child autonomy is managed by the provider until the session is opened'
          }
        />
      );
    }
    if (activeSession && isProjectWorker(activeSession)) {
      return (
        <ReadOnlyAutonomy
          label={AUTONOMY_LABELS[activeSession.autonomy]}
          tooltip="Routine steps run on their own. Merging to main, deploying, deleting outside its worktree, payments and messages outside the team wait for you."
        />
      );
    }
    if (!showsAutonomy) return null;
    if (activeSession) {
      return (
        <AutonomySelector
          placement={`${pickerSide}-start`}
          compact={phone}
          scope="session"
          provider={activeSession.provider}
          value={state.pendingAutonomy?.autonomy ?? activeSession.autonomy}
          pending={state.pendingAutonomy !== undefined}
          onSelect={(level) => {
            const requestId = newClientRef();
            dispatch({
              type: 'AUTONOMY_UPDATE_REQUESTED',
              appSessionId: activeSession.appSessionId,
              requestId,
              autonomy: level,
            });
            updateSessionSettings({
              appSessionId: activeSession.appSessionId,
              requestId,
              autonomy: level,
            });
          }}
        />
      );
    }
    return (
      <AutonomySelector
        placement={`${pickerSide}-start`}
        compact={phone}
        scope="draft"
        provider={composerProvider}
        value={draftAutonomy}
        onSelect={(level) => {
          dispatch({ type: 'SET_DRAFT_AUTONOMY', autonomy: level });
        }}
      />
    );
  })();
  const modelPicker = (
    <>
      <Chip
        ref={modelChipRef}
        aria-haspopup="dialog"
        aria-expanded={modelsOpen}
        onPointerEnter={() => {
          void (editsRoles ? loadModelSelectorPopover() : loadChatModelPopover());
        }}
        onClick={() => {
          showModels((open) => !open);
        }}
        // On a phone it shares the row with the + and the other chips.
        className={phone ? 'touch-target max-w-32' : 'max-w-52'}
        title={resolveModelPickerTitle(childSettingsTarget, missionPreview, selectedModelLabel)}
      >
        {(() => {
          if (childSettingsTarget) {
            return (
              <>
                <ModelIcon
                  provider={providerOf(
                    state.models.find((model) => model.id === childSettingsTarget.modelId),
                    childSettingsTarget.modelId,
                  )}
                  size={14}
                />
                <span className="truncate">{childSettingsTarget.label}</span>
              </>
            );
          }
          if (missionPreview) {
            return (
              <>
                <SlidersHorizontal className="size-icon-sm shrink-0" />
                <span>Models</span>
              </>
            );
          }
          return (
            <>
              <ModelIcon
                provider={resolveModelProvider(
                  chipModel,
                  primaryModelId,
                  PROVIDER_MARKS[composerProvider],
                )}
                size={14}
              />
              {isDroidProxyModel(chipModel, primaryModelId) && (
                <span className="shrink-0 flex items-center">
                  <DroidProxyMark size={12} />
                </span>
              )}
              {/* A crowded phone row cuts the reasoning label before the model's. */}
              <span className="truncate text-primary phone:min-w-10">
                {shortModelName(selectedModelLabel)}
              </span>
              {fastMode && offersFastMode(composerProvider) && (
                <Zap
                  size={11}
                  fill="currentColor"
                  className="shrink-0 text-accent"
                  aria-label={`Fast mode: ${FAST_MODE_HINT}`}
                />
              )}
            </>
          );
        })()}
      </Chip>

      {/* Outside the layer, so an opening transition waits for the picker. */}
      <Suspense fallback={null}>
        <Popover
          open={modelsOpen}
          onClose={() => {
            setModelsOpen(false);
          }}
          anchorRef={modelChipRef}
          // A pick resizes the chip and the reasoning chip beside it; the end
          // of the row they share stays put, so the open picker does too.
          alignRef={modelControlsRef}
          label={missionPreview ? 'Models' : 'Model'}
          placement={`${pickerSide}-end`}
        >
          {editsRoles ? (
            <ModelSelectorPopover
              appSessionId={appSessionId}
              singleAgent={!missionPreview}
              childTarget={childSettingsTarget}
            />
          ) : (
            <ChatModelPopover appSessionId={appSessionId} />
          )}
        </Popover>
      </Suspense>
    </>
  );
  const reasoningChip = (
    <ReasoningChip
      compact={phone}
      appSessionId={appSessionId}
      model={chipModel}
      effort={primaryReasoning}
      ultracode={runsUltracode(
        chatScoped ? chatModelSettings?.ultracode : harnessModel.ultracode,
        chipModel,
      )}
      placement={`${pickerSide}-end`}
    />
  );
  const actionSlotContent = (() => {
    if (voiceHere) {
      return (
        <Suspense fallback={null}>
          <VoiceComposerControls />
        </Suspense>
      );
    }
    if (!canStartVoice) return sendButton;
    return (
      <div ref={voiceSlotRef}>
        <Suspense fallback={sendButton}>
          <VoiceSendSlot showSend={showSendAction} onVoice={startVoice}>
            {sendButton}
          </VoiceSendSlot>
        </Suspense>
        {voiceRunningOn !== null && (
          <Suspense fallback={null}>
            <VoiceTakeoverPopover
              open={takeoverOpen}
              onClose={() => {
                setTakeoverOpen(false);
              }}
              anchorRef={voiceSlotRef}
              runningOn={voiceRunningOn}
              onTakeOver={() => {
                voice.close();
                startHere();
              }}
            />
          </Suspense>
        )}
      </div>
    );
  })();
  // Touch keeps Stop beside a draft's Send, side by side. A tap on either
  // leaves the field focused, so the keyboard stays up between messages.
  const actionSlot = (
    <div
      className="absolute bottom-0 right-1.5 flex items-center gap-2"
      style={{ height: ROW_HEIGHT }}
      // Pressing Send on touch must not take focus from the draft and drop the keyboard.
      onMouseDown={(event) => {
        if (touch) event.preventDefault();
      }}
    >
      {stopBesideSend && (
        <StopBesideSend
          // The desktop Stop returns untaken steers to the draft; on touch the draft stays, so they drop.
          onStop={() => {
            if (activeSession)
              interruptVisibleSession(activeSession.appSessionId, targetChildSessionId);
          }}
        />
      )}
      <div ref={scheduleAnchorRef}>{actionSlotContent}</div>
    </div>
  );
  const modeLabel = (() => {
    if (missionPreview) {
      return (
        <div className="mb-2 px-1 text-label" style={{ color: ACCENT }}>
          Mission preview
        </div>
      );
    }
    if (!isSpecMode) return null;
    return <div className="mb-2 px-1 text-label text-warning">Spec mode</div>;
  })();

  return (
    <ComposerFrame
      centered={centered}
      // The 12px foot centres the row under the field on the sidebar's Settings row.
      className={`w-full min-w-0 shrink-0 pb-3 pt-2 phone:pb-2 ${compact ? 'px-3' : 'px-6 phone:px-3'}`}
      // The transcript keeps its own 24px padding inside the panel inset; the
      // composer must too, or its centre drifts 12px off the transcript's.
      style={{ paddingRight: rightInset ? 312 + 24 : undefined }}
    >
      <div
        // The composer is the transcript column plus its own text inset on each
        // side (16px content padding, 6px editor line padding = 22px), so the
        // text you type starts on the same edge as the messages above it.
        className={`relative mx-auto min-w-0 ${compact ? 'max-w-4xl' : 'max-w-composer'}`}
        onDragOver={fileDrop.onDragOver}
        onDrop={fileDrop.onDrop}
      >
        <ComposerMenu
          open={menuOpen}
          anchorRef={editorCardRef}
          entries={menu.entries}
          activeKey={activeKey}
          stagedKeys={stagedRowKeys}
          onHoverRow={setActiveRowKey}
          onRunRow={runMenuItem}
        />

        {activeSession && !targetChildSessionId && (
          <SideChatRestoreButton sourceAppSessionId={activeSession.appSessionId} />
        )}
        {/* The full voice surface covers this composer and shows the approvals
            and questions itself, so only one of the two places owns an ask at a time. */}
        {/* On a short phone screen the asks and the queue above the field stop
            at a share of the visible height and scroll, so the transcript
            keeps some room; the bleed keeps the cards' shadows unclipped. */}
        <div
          className="phone:-mx-3 phone:-mt-3 phone:overflow-y-auto phone:overscroll-contain phone:px-3 phone:pt-3"
          style={phone ? INLINE_STACK_PHONE_STYLE : undefined}
        >
          <InlineInteractions
            appSessionId={appSessionId}
            plans
            permissions={!voiceCoversComposer}
            questionsWhileWorking={!voiceCoversComposer}
          />

          {modeLabel}

          {queue.length > 0 && (
            <Suspense fallback={null}>
              <QueuedPrompts
                queue={queue}
                usageLimit={usageLimit}
                workspaceRoot={cwd}
                onReorder={reorderQueue}
                onEdit={editQueuedInComposer}
                onRemove={removeQueued}
              />
            </Suspense>
          )}
          {activeSession && visibleTarget.kind === 'primary' && (
            <Suspense fallback={null}>
              <ScheduledPrompts
                key={activeSession.appSessionId}
                appSessionId={activeSession.appSessionId}
                workspaceRoot={cwd}
              />
            </Suspense>
          )}
        </div>

        {/* The usage tabs share this slot with StartInBar, which only shows
            before a chat exists and steps aside while /usage is open. */}
        {(Boolean(activeSession) || usageOpen) && (
          <Suspense fallback={null}>
            <UsageTabs
              provider={composerProvider}
              connected={runtimeReady}
              panelOpen={usageOpen}
              onClosePanel={() => {
                setUsageOpen(false);
              }}
              chat={
                activeSession &&
                (visibleTarget.kind === 'primary' || activeSession.droidProfile !== undefined)
                  ? {
                      usageLimit: visibleTarget.kind === 'primary' ? usageLimit : undefined,
                      droidProfile: activeSession.droidProfile,
                    }
                  : undefined
              }
              onSwitchModel={() => {
                showModels(true);
              }}
            />
          </Suspense>
        )}
        {showStartIn && !usageOpen && (
          // The composer's own corner, carried onto the tab above it.
          <div
            data-snow-ledge
            className="relative z-0 mx-10 -mb-3 min-w-0 rounded-t-lg bg-surface px-4 pb-4 pt-1.5 shadow-sm"
          >
            <StartInBar />
          </div>
        )}

        {/* The dock line is a composer attachment, so it leaves while a question
            owns the field. Keyed by chat so switching sessions swaps dock height
            on frame 1 instead of holding the old session's exit animation. */}
        {!questionCoversField && (
          <ComposerDock key={appSessionId ?? 'none'} appSessionId={appSessionId} />
        )}

        {voiceHere && (
          <Suspense fallback={null}>
            <VoiceOrbDock />
          </Suspense>
        )}

        {/* A question takes the draft's place inside the composer's own slot;
            the draft stays mounted behind it. While it is asked the slot reads
            as a docked surface rather than a typeable field. */}
        <div
          ref={editorCardRef}
          data-snow-ledge
          className={`relative z-10 rounded-lg ${
            questionCoversField
              ? 'bg-surface shadow-sm'
              : 'bg-elevated dark:focus-within:bg-gradient-to-b dark:focus-within:from-text/5 dark:focus-within:to-text/5'
          }`}
          // Notices rest above it (ui/Toaster).
          style={centered ? undefined : { anchorName: '--docked-composer' }}
        >
          <InlineInteractions
            appSessionId={appSessionId}
            questions={!voiceCoversComposer}
            questionSurface="composer"
          />
          {!questionCoversField && hasTiles && (
            <ComposerAttachments
              draftKey={draftKey}
              pastedTexts={pastedTexts}
              onChangePastedText={(id, text) => {
                composerDraft.updatePastedText(id, { text });

                setRecalled();
              }}
              onRemovePastedText={composerDraft.removePastedText}
              onMovePastedText={(pasted) => {
                addToDraft(pasted.text);
                composerDraft.removePastedText(pasted.id);
                setRecalled();
              }}
              libraryArtifacts={libraryArtifacts}
              designMarks={designMarks}
              images={imageAttachments.images}
              files={fileAttachments.files}
              attachedImagePaths={attachedImagePaths}
              attachedDocumentPaths={attachedDocumentPaths}
              workspaceRoot={cwd}
              canvasReferenceOf={canvasImages.referenceOf}
              onInsertMark={(mark) => {
                insertMarkReference(mark.anchor.mark);
              }}
              onRemoveMark={(mark) => {
                if (activeSession) removeDesignMark(activeSession.appSessionId, mark.anchor.id);
              }}
              onOpenImage={(image) => {
                setViewedImage(image.id);
              }}
              onRemoveImage={removeImage}
              onRemoveFile={fileAttachments.remove}
              onOpenPath={setViewedImage}
              onRemovePath={removeAttachedPath}
            />
          )}
          {!questionCoversField && (
            <Suspense fallback={null}>
              <ComposerQuotes
                key={draftKey}
                pastedTexts={pastedTexts}
                onReply={(id, reply) => {
                  composerDraft.updatePastedText(id, { reply });
                  setRecalled();
                  editorRef.current?.focus();
                }}
                onRemove={(id) => {
                  composerDraft.removePastedText(id);
                  editorRef.current?.focus();
                }}
              />
            </Suspense>
          )}

          {!questionCoversField && missionAutonomyGateOpen && missionPreview && !activeSession && (
            <div className="mx-3 mt-3 flex items-center gap-3 rounded-lg bg-bg/60 px-3 py-2.5">
              <p className="flex-1 min-w-0 text-caption text-secondary">
                Missions run unattended, so they need{' '}
                <span className="text-primary font-medium">High autonomy</span> to start.
              </p>
              <button
                onClick={() => {
                  dispatch({ type: 'SET_DRAFT_AUTONOMY', autonomy: 'high' });
                  setMissionAutonomyGateOpen(false);
                  void handleSubmit('queue', 'high');
                }}
                className="shrink-0 h-control-sm px-2.5 rounded-md text-label text-bg transition-opacity hover:opacity-90"
                style={{ background: ACCENT }}
              >
                Set High and start
              </button>
              <button
                onClick={() => {
                  setMissionAutonomyGateOpen(false);
                }}
                className="shrink-0 h-control-sm px-2 rounded-md text-label text-muted hover:text-primary transition-colors"
              >
                Not now
              </button>
            </div>
          )}

          <div
            // A phone's chip row reads this width to drop the autonomy label:
            // the field's, which a running turn's Stop does not change.
            className="relative min-w-0 phone:[container-type:inline-size]"
            style={fieldStyle}
            hidden={questionCoversField}
            onPointerDownCapture={(event) => {
              if (event.button === 2) preloadSelectionMenu();
            }}
          >
            <DraftSelections items={composerSelections} onWidthChange={setSelectionsIndent} />
            {/* The draft renders markdown as it is typed; the editor owns
                typing while `input` here stays the source of truth for sends,
                seeds, and formatting actions. */}
            <Suspense
              fallback={
                <div className="text-prose text-muted/50" style={FIELD_FALLBACK_STYLE}>
                  {promptPlaceholder}
                </div>
              }
            >
              <ComposerEditor
                ref={editorRef}
                value={input}
                ariaLabel="Prompt"
                placeholder={composerSelections.length > 0 ? '' : promptPlaceholder}
                prediction={prediction}
                leadPx={fieldInsets.leadPx}
                trailPx={fieldInsets.trailPx}
                indentPx={selectionsIndent}
                skills={invocableSkills}
                onChange={editDraft}
                onCaret={setCaret}
                onPasted={keepPastedSlash}
                onKeyDown={handleKeyDown}
                onContextMenu={(event) => {
                  preloadSelectionMenu();
                  draftEditing.openMenu(event);
                }}
                onPasteFiles={addComposerFiles}
                onPasteLongText={addPastedText}
                onReady={() => {
                  setEditorReady(true);
                }}
              />
            </Suspense>
            {/* On a phone the chips share the +'s row under the draft, up to the
                send; a narrow row drops the autonomy label first, then the
                model name truncates. */}
            <div
              className={cn(
                'absolute bottom-0 left-2 flex min-w-0 items-center gap-1',
                phone && (actionsWide ? 'right-24' : 'right-12'),
              )}
              style={{ height: ROW_HEIGHT }}
            >
              <AddMenu
                open={addMenuOpen}
                onOpenChange={setAddMenuOpen}
                draftKey={draftKey}
                appSessionId={appSessionId}
                workspaceCwd={cwd}
                visualizeSelected={visualizeSelected || visualizeInline}
                specMode={isSpecMode}
                onAttachFiles={() => {
                  void handleAttachFiles();
                }}
                onToggleVisualize={toggleVisualize}
                commands={slashCommands}
                catalog={catalog}
                appTools={appTools}
                connectors={connectors}
                // What it adds lands at the caret, as if typed there.
                onPickRow={(row) => {
                  // A harness reads a command only at the start of the prompt.
                  runCatalogRow(row, row.kind === 'command' ? { start: 0, end: 0 } : caretRange());
                }}
                onReturnFocus={() => {
                  editorRef.current?.focus();
                }}
                composerRef={editorCardRef}
                placement={`${pickerSide}-start`}
              />
              {phone && (
                <>
                  {autonomyControl}
                  {modelControl ?? modelPicker}
                  {!editsRoles && reasoningChip}
                </>
              )}
            </div>
            {actionSlot}
          </div>
        </div>

        {/* The rest sits in one quiet row under the field that never wraps. The
            model's name gives way first, so how far the agent may act stays readable. */}
        {!phone && (
          <div className="flex min-w-0 items-center gap-1 pl-2.5 pt-2 text-label font-normal">
            <AccountMark profile={activeSession?.droidProfile} className="px-2" />
            {autonomyControl}
            {references.canvasKey && (
              <Suspense fallback={null}>
                <CanvasDesignSystem canvasKey={references.canvasKey} appSessionId={appSessionId} />
              </Suspense>
            )}
            {designTools}
            <div
              ref={modelControlsRef}
              className="composer-model-controls flex min-w-36 flex-1 items-center justify-end gap-1"
            >
              {modelControl ?? modelPicker}
              {!editsRoles && reasoningChip}
            </div>
          </div>
        )}
      </div>

      <ComposerImageViewer
        images={imageAttachments.images}
        attachedPaths={attachedImagePaths}
        workspaceRoot={cwd}
        openKey={viewedImage}
        onOpen={setViewedImage}
        onCrop={imageAttachments.applyCrop}
      />
      {feedbackReport && (
        <Suspense fallback={null}>
          <LazyFeedbackModal
            initialReport={feedbackReport}
            onClose={() => {
              setFeedbackReport(null);
            }}
          />
        </Suspense>
      )}
      {draftEditing.menu && (
        <LazyBoundary
          loading={null}
          error={null}
          onError={() => {
            toast.error('Prompt actions could not load. Reload DROIDEX to restore them.');
          }}
        >
          <LazySelectionMenu
            menu={draftEditing.menu}
            onFormat={applyFormat}
            onEdit={draftEditing.applyEdit}
            onClose={draftEditing.closeMenu}
            canSchedule={hasContent && !appUpdateInstalling}
            onSchedule={primaryScheduleTarget ? promptSchedule.open : undefined}
          />
        </LazyBoundary>
      )}
      {promptSchedule.scheduleTarget &&
        activeSession?.appSessionId === promptSchedule.scheduleTarget.appSessionId &&
        visibleTarget.kind === 'primary' && (
          <Suspense fallback={null}>
            <SchedulePromptPopover
              anchorRef={scheduleAnchorRef}
              sessionTitle={activeSession.title}
              onSave={promptSchedule.save}
              onClose={() => {
                // Scheduling opens from the draft's menu, so a close from inside
                // the panel (Escape, Close, Save) hands focus back to the draft;
                // a click elsewhere keeps its own focus.
                const focused = document.activeElement;
                if (focused instanceof Element && focused.closest('[role="dialog"]')) {
                  editorRef.current?.focus();
                }
                promptSchedule.close();
              }}
            />
          </Suspense>
        )}
    </ComposerFrame>
  );
}
