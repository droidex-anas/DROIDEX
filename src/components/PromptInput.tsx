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
} from '../lib/commands';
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
import { ImageLightbox } from './media/ImageLightbox';
import { imageSrc, partitionImagePaths } from '../lib/localImage';
import { isDurableAttachmentPath } from '../lib/fileKind';
import ComposerDock from './composer/ComposerDock';
import { QueuedPrompts } from './composer/QueuedPrompts';
import { useAppUpdate } from '../lib/appUpdate';
import { activeDraftTileId } from '../features/tabs/tabNavigation';
import { activeProduct } from '../features/tabs/tabStrip';
import {
  chatWorktreeName,
  prepareChatWorkingDirectory,
  type ChatWorkingDirectoryResult,
} from '../lib/chatWorkspace';
import type { QueuedPrompt } from '../lib/promptQueue';
import { removeDesignMark, setDesignMarks, useDesignMarks } from './browser/designMarks';
import {
  claimPendingLibraryArtifacts,
  clearStagedLibraryArtifacts,
  removeStagedLibraryArtifact,
  useStagedLibraryArtifacts,
} from '../features/library/stagedLibraryArtifacts';
import { draftEffortFor, resolveReasoningEffortDisplay } from '../lib/reasoningEffort';
import { displayedModelSettings } from '../lib/pendingModelSettings';
import { FAST_MODE_HINT, offersFastMode } from '../lib/fastMode';
import { offersContextWindow } from '../lib/contextWindow';
import { compactionSettingsSnapshot } from '../lib/compactionSettings';
import { ComposerFrame } from './composer/ComposerFrame';
import { ReasoningChip } from './composer/ReasoningChip';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { composerTextAfterSeed, resetComposerAfterSubmit } from '../lib/composerReset';
import { chipRemovedByBackspace } from '../lib/composerChips';
import { inlineSkillToken, skillsNamedInline } from '../lib/composePrompt';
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
import { useComponentMentions } from './composer/useComponentMentions';
import { useFrameMentions } from './composer/useFrameMentions';
import { useCanvasImageReferences } from './composer/useCanvasImageReferences';
import { NEW_CANVAS_KEY, oweCreatedCanvasChoice } from '../features/canvas/designSystemChoices';
import { oweCreatedCanvasSeed } from '../features/canvas/librarySeed';
import { createComposerTranscriptSelector } from './composer/composerTranscript';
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
import { Chip } from './ui/Chip';
import { Popover } from './ui/Popover';
import { LazyBoundary } from './ui/LazyBoundary';
import { AUTONOMY_LABELS, missionStartAllowed } from '../lib/autonomy';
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
import type { Autonomy, SkillInfo, ProviderMention } from '@droidex/protocol';
import { useSessionWorkingDirectory } from '../hooks/useSessionWorkingDirectory';
import type { ChildSessionInfo } from '../hooks/storeChildSession';
import { useRuntimeHealth } from '../hooks/useRuntimeHealth';
import { toast } from '../lib/toast';
import { createProject } from '../features/projects/client';

// The live-markdown editor is a heavy chunk of the bundle, so it loads on
// first composer paint rather than blocking the app's initial JavaScript.
const ComposerEditor = lazy(() => import('./composer/ComposerEditor'));
const loadSelectionMenu = () => import('./composer/SelectionMenu');
const LazySelectionMenu = lazy(loadSelectionMenu);
function preloadSelectionMenu() {
  // Preload is speculative; the boundary owns a failure when the menu opens.
  void loadSelectionMenu().catch(() => undefined);
}
const SchedulePromptPopover = lazy(() => import('../features/automations/SchedulePromptPopover'));
const ScheduledPrompts = lazy(() => import('../features/automations/ScheduledPrompts'));
// Usage shows only after /usage, a limit or a pace warning, so its slot is not
// part of the composer's first frame.
const UsageTabs = lazy(() =>
  import('./composer/UsageTabs').then((m) => ({ default: m.UsageTabs })),
);
// The attachment viewer and its crop tool open only from a chip click.
const ImageViewerModal = lazy(() =>
  import('./composer/ImageViewerModal').then((m) => ({ default: m.ImageViewerModal })),
);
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
    '--composer-min-height' | '--composer-foot' | '--composer-lead' | '--composer-trail',
    string
  > &
  Partial<Record<'--composer-max-height' | '--composer-scroll-mask', string>>;
// One line between the + and the send, growing with the draft.
const ROW_FIELD_INSETS = { leadPx: 44, trailPx: 50 };
const ROW_FIELD: FieldStyle = {
  '--composer-min-height': '52px',
  '--composer-foot': '0px',
  '--composer-lead': `${String(ROW_FIELD_INSETS.leadPx)}px`,
  '--composer-trail': `${String(ROW_FIELD_INSETS.trailPx)}px`,
};
// A new chat's home: room for a few lines, with the + and the send under them.
const HOME_FIELD_INSETS = { leadPx: 16, trailPx: 16 };
const HOME_FIELD: FieldStyle = {
  '--composer-min-height': '112px',
  '--composer-foot': '40px',
  '--composer-lead': `${String(HOME_FIELD_INSETS.leadPx)}px`,
  '--composer-trail': `${String(HOME_FIELD_INSETS.trailPx)}px`,
};
// A phone's composer is the home field everywhere, its draft capped at five
// lines (plus the 16px padding above and below, and the foot) before it scrolls.
const PHONE_FIELD: FieldStyle = {
  ...HOME_FIELD,
  '--composer-max-height': 'calc(var(--line-height-body-lg) * 5 + 72px)',
  // Scrolled text fades through the padding above and below it, not cut at the edge.
  '--composer-scroll-mask':
    'linear-gradient(to bottom, transparent, black 16px, black calc(100% - 16px), transparent)',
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
  padding: '16px var(--composer-trail) calc(16px + var(--composer-foot)) var(--composer-lead)',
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

// What a project started by voice is first told, before anything is said.
const VOICE_PROJECT_TASK =
  'The user is about to say the goal of this project out loud, in a voice conversation on this chat. Until they do there is nothing to plan: reply with one short question asking what this project should get done.';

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

export default function PromptInput({
  appSessionId,
  draftTileId = null,
  rightInset = false,
  compact = false,
  placeholder,
  designTools,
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
      questionPending: Boolean(appSessionId && current.pendingQuestions[appSessionId]?.length),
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
    attachedFiles,
    attachedFileItems,
    attachPath,
    removeAttachedPath,
    replaceAttachedPaths,
    appendAttachedPaths,
    activeSkills,
    setActiveSkills,
    visualizeSelected,
    setVisualizeSelected,
    imageAttachments,
    fileAttachments,
  } = composerDraft;
  const [caret, setCaret] = useState(0);
  // Shell-style prompt history: null while composing, otherwise an index into
  // promptHistory. The draft is stashed so ArrowDown past the newest restores it.
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const draftBeforeHistory = useRef('');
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
  const [viewerImageId, setViewerImageId] = useState<string | null>(null);
  // A path-only attachment has no staged copy to crop, so it opens the
  // read-only lightbox instead of the composer's image viewer.
  const [viewerPath, setViewerPath] = useState<string | null>(null);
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
  // Skills and plugins live on the draft's first line; attachments keep their own
  // row above it. Backspace at the start of the draft takes the first line's
  // selections off, and on an empty draft goes on up through the attachments.
  const hasAttachmentChips =
    attachedFiles.length > 0 ||
    imageAttachments.images.length > 0 ||
    fileAttachments.files.length > 0;
  // Marks picked in this chat's browser, which go out with the next prompt.
  // Their chips lead the row, so Backspace takes them last.
  const designMarks = useDesignMarks(state.activeSession?.appSessionId);
  const libraryArtifacts = useStagedLibraryArtifacts(draftKey);
  useEffect(() => {
    if (!appSessionId) {
      claimPendingLibraryArtifacts(draftKey);
    }
  }, [appSessionId, draftKey]);

  const removeLastAttachment = () => {
    const { images, files: documents } = partitionImagePaths(attachedFiles);
    const removal = chipRemovedByBackspace({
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
  const primaryIsLive = useSessionLive(appSessionId);
  const usageLimit = useActiveUsageLimit(activeSession?.usageLimit, primaryIsLive);

  // A stored pick this build cannot run falls back to Droid, and the chip shows
  // the fallback rather than a selection the picker would render as disabled.
  const draftProvider = effectiveProvider(state.draftProvider, state.providerStatuses);
  // Mission Control and compaction are Droid's own subsystems, and only some
  // providers can plan. A chat hides the controls its provider cannot work.
  const composerProvider = activeSession?.provider ?? draftProvider;
  const droidComposer = composerProvider === 'droid';
  const specComposer = supportsSpecMode(composerProvider);
  // A project's lead runs in auto mode, so a project draft offers no spec.
  const draftingProject = !activeSession && state.draftChat?.project === true;
  // For an existing chat session the mode is whatever the session actually is
  // (so a chat reopened in spec mode shows Spec); only fall back to the global
  // compose flag while drafting a brand-new chat.
  const isSpecMode =
    specComposer && activeSession?.sessionPurpose !== 'mission-control'
      ? activeSession?.interactionMode === 'spec' ||
        (!activeSession && state.specMode && !draftingProject)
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
  const selectTranscript = useMemo(
    () =>
      createComposerTranscriptSelector(activeSession?.appSessionId ?? null, targetChildSessionId),
    [activeSession?.appSessionId, targetChildSessionId],
  );
  const { promptHistory, hasAppContext } = useStoreSelector(selectTranscript);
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
    ...(state.compactionTokenLimit === undefined
      ? {}
      : { compactionTokenLimit: state.compactionTokenLimit }),
  };
  const isLive = visibleTarget.kind === 'child' ? visibleTarget.canInterrupt : primaryIsLive;
  const visibleTargetKey =
    visibleTarget.kind === 'child'
      ? `child:${visibleTarget.parentAppSessionId}:${visibleTarget.childSessionId}`
      : activeSession
        ? `primary:${activeSession.appSessionId}`
        : state.missionControlMode
          ? 'mission-draft'
          : 'chat-draft';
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
    draftingProject,
    primaryActionsEnabled,
    selectVisualize: () => {
      setVisualizeSelected(true);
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
    setHistoryIndex(null);
  };
  const draftEditing = useDraftEditing({ input, editDraft, editorRef });

  // Writes @N at the caret, so the prompt can say which mark it means.
  const insertMarkReference = (number: number | undefined) => {
    const editor = editorRef.current;
    if (number === undefined || !editor) return;
    const before = input.slice(0, editor.selection().start);
    editor.insert(`${before && !/\s$/.test(before) ? ' ' : ''}@${String(number)} `);
  };

  const { applyFormat } = draftEditing;

  const trigger = useMemo(() => composerTrigger(input, caret), [input, caret]);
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
  // The skills this prompt invokes: the ones staged as chips, then the ones
  // named mid-sentence, which the draft's own text holds.
  const invokedSkills = useMemo(() => {
    const staged = new Set(activeSkills.map(catalogRowKey));
    const inline = skillsNamedInline(input, invocableSkills).filter(
      (skill) => !staged.has(catalogRowKey(skill)),
    );
    return inline.length > 0 ? [...activeSkills, ...inline] : activeSkills;
  }, [activeSkills, input, invocableSkills]);
  const skillNames = useMemo(() => invocableSkills.map((skill) => skill.name), [invocableSkills]);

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
            files,
            frames: frameMentions.frames,
            components: componentMentions.components,
          })
        : EMPTY_COMPOSER_MENU,
    [trigger, files, catalog, slashCommands, frameMentions.frames, componentMentions.components],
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
    if (activeSkills.every((row) => row.provider === composerProvider)) return;
    setActiveSkills((prev) => prev.filter((row) => row.provider === composerProvider));
  }, [activeSkills, composerProvider, setActiveSkills]);

  // History recall, canvas imports, and viewers are transient to the conversation shown.
  useLayoutEffect(() => {
    setHistoryIndex(null);
    setViewerImageId(null);
    setViewerPath(null);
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
    setHistoryIndex(null);
    // A taken-back steer comes back whole: its chips and replies too.
    if (composerSeed.prompt) {
      restoreRef.current?.(composerSeed.prompt);
      dispatch({ type: 'CONSUME_COMPOSER_SEED', id: composerSeed.id });
      return;
    }
    // Notes and suggestion cards append to an in-progress draft. A surface
    // that explicitly starts a fresh chat can replace stale mounted input.
    const text = composerTextAfterSeed(input, composerSeed.text, composerSeed.replace);
    setInput(text);
    if (composerSeed.focus) pendingCaret.current = text.length;
    seedToSend.current = composerSeed.send ? text : null;
    setVisualizeSelected(false);
    // Consume the seed so a later remount (e.g. toggling Mission Control, which
    // unmounts this input) does not re-apply stale text over the user's edits,
    // and guard by seed id so a double-invoked effect cannot duplicate the text.
    dispatch({ type: 'CONSUME_COMPOSER_SEED', id: composerSeed.id });
  }, [composerSeed, input, dispatch, setVisualizeSelected, submitSettled]);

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
  // A new project is drafted in this same composer; its first message starts
  // the project's lead instead of an ordinary chat.
  const projectDraft = draftingProject && !missionPreview;
  // The clientRef of a project this composer is starting, so a second send or
  // a press of the orb cannot start another while it is on its way.
  const projectStartRef = useRef<string | null>(null);
  const releaseProjectStart = (clientRef: string) => {
    if (projectStartRef.current === clientRef) projectStartRef.current = null;
  };

  const designComposer = state.designComposer;
  const draftAutonomy: Autonomy = draftSessionAutonomy({
    design: designComposer,
    project: projectDraft,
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
  const selectedModel = primaryModelId
    ? composerModels.find((m) => m.id === primaryModelId)
    : undefined;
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
  // published.
  const draftModelSettings = {
    ...(primaryModelId ? { modelId: primaryModelId } : {}),
    ...(draftReasoning ? { reasoningEffort: draftReasoning } : {}),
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

  // A skill, plugin or app the next prompt carries, picked over `range` of the
  // draft: the typed `/` or `@` token, or the caret for the plus menu. A
  // harness command is words: it takes its arguments from what follows, so it
  // lands in the draft and the send button stays the only thing that starts a
  // turn. A skill picked after other words stays where it was written, as its
  // name in inline code that the draft draws as its chip, so the agent reads
  // which part of the prompt it is for; the text then holds it, and deleting
  // the chip drops it. The text holds only the name, so a skill that shares
  // its name with another is staged instead, which keeps the one picked.
  // Anything else is staged as a chip at the start of the draft.
  const runCatalogRow = (row: SkillInfo, range: DraftRange) => {
    if (row.kind === 'command') {
      replaceDraft(range, `/${row.name} `);
      return;
    }
    const sameName = invocableSkills.filter((skill) => skill.name === row.name).length;
    if (row.kind === 'skill' && sameName === 1 && input.slice(0, range.start).trim() !== '') {
      setActiveSkills((prev) => prev.filter((skill) => skill.filePath !== row.filePath));
      replaceDraft(range, `${inlineSkillToken(row.name)} `);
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
    if (projectDraft)
      return {
        kind: 'project',
        pendingStart: projectStartRef,
        releaseStart: releaseProjectStart,
        start: startProject,
      };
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
        hasAppContext,
        provider: composerProvider,
        harnessCommands,
        draft: {
          input,
          visualizeSelected,
          activeSkills: invokedSkills,
          invocableSkills,
          revision: composerDraft.revision,
          clearTextAndHistory: () => {
            setInput('');
            setHistoryIndex(null);
          },
          resetHistory: () => {
            setHistoryIndex(null);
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
            clear: () => {
              clearStagedLibraryArtifacts(draftKey);
            },
          },
          closeViewers: () => {
            setViewerImageId(null);
            setViewerPath(null);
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
          isWaitingFor: (clientRef) => turnStartingClientRef.current === clientRef,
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
          resetComposerAfterSubmit({
            draftUntouched: composerDraft.revision() === revision,
            clearImages: () => {
              imageAttachments.clearReady(intakeCutoff);
              fileAttachments.clearReady(intakeCutoff);
              setViewerImageId(null);
              setViewerPath(null);
            },
            resetDraft: () => {
              composerDraft.resetSubmittedDraft();
              setHistoryIndex(null);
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
    harnessCommands,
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

  const restorePromptToComposer = (p: QueuedPrompt) => {
    if (!activeSession) return;
    // The queued prompt carries its own files; drop anything pasted after it
    // was queued so it doesn't ride along on the edited prompt, and delete
    // those temp files — no prompt ever referenced them.
    composerDraft.clearAndDiscardAttachments();
    setInput(p.text);
    // Its own attachments come back as chips: images among them render as
    // thumbnails again, so the restored draft looks like the one that was queued.
    replaceAttachedPaths(p.files);
    // Rows come back by identity, so an app or plugin chip returns too and two
    // skills that share a name are not confused. A prompt queued before rows
    // carried one falls back to its skill names.
    const rowKeys = new Set(p.rowKeys);
    setActiveSkills(
      chipsBeside(
        p.text,
        rowKeys.size > 0
          ? catalog.filter((row) => rowKeys.has(catalogRowKey(row)))
          : invocableSkills.filter((skill) => p.skills.includes(skill.name)),
      ),
    );
    // A queued App request already carries /visualize in its text, so the chip
    // would add a second copy of the command.
    setVisualizeSelected(false);
    // A design prompt's marks come back as chips; anything staged since goes.
    setDesignMarks(activeSession.appSessionId, p.design?.references ?? []);
    references.restore(p);
    requestAnimationFrame(() => editorRef.current?.focus());
  };

  // A steer taken back while the composer already holds a draft joins it
  // instead of replacing it, so two take-backs in a row both come back.
  const appendPromptToComposer = (p: QueuedPrompt) => {
    if (!activeSession) return;
    setInput((current) => (current.trim() ? `${current}\n\n${p.text}` : p.text));
    appendAttachedPaths(p.files);
    // Without saved rows, a returned prompt's skills and catalog mentions still
    // bring their chips back, a mention by its full identity.
    const rowKeys = new Set(p.rowKeys);
    const mentionKey = (mention: ProviderMention) =>
      `${mention.kind}:${mention.name}:${mention.path ?? ''}`;
    const mentioned = new Set(p.mentions?.map(mentionKey));
    const added = chipsBeside(
      p.text,
      rowKeys.size > 0
        ? catalog.filter((row) => rowKeys.has(catalogRowKey(row)))
        : [
            ...invocableSkills.filter((skill) => p.skills.includes(skill.name)),
            ...catalog.filter((row) => {
              const mention = mentionsForRows(composerProvider, [row]).at(0);
              return mention !== undefined && mentioned.has(mentionKey(mention));
            }),
          ],
    );
    setActiveSkills((current) => {
      const have = new Set(current.map(catalogRowKey));
      const next = [...current];
      for (const row of added) {
        if (have.has(catalogRowKey(row))) continue;
        have.add(catalogRowKey(row));
        next.push(row);
      }
      return next;
    });
    references.restore(p);
    requestAnimationFrame(() => editorRef.current?.focus());
  };

  const editQueuedInComposer = (p: QueuedPrompt) => {
    if (!activeSession) return;
    const appSessionId = activeSession.appSessionId;
    const ownedPaths = p.files.filter(isDurableAttachmentPath);
    if (ownedPaths.length === 0) {
      restorePromptToComposer(p);
      dispatch({ type: 'REMOVE_QUEUED_PROMPT', appSessionId, id: p.id });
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
        restorePromptToComposer(p);
        dispatch({ type: 'REMOVE_QUEUED_PROMPT', appSessionId, id: p.id });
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
  // A taken-back steer only ever adds to the draft: whatever the composer
  // holds (text, chips, marks, attachments still encoding) stays.
  restoreRef.current = appendPromptToComposer;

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

  // Capture-phase keydown from the editor: consuming a key here (prevent +
  // stop propagation) keeps the editor's own keymap from also seeing it.
  const handleKeyDown = (e: KeyboardEvent) => {
    // A key pressed inside a rendered table's cell belongs to that cell. The
    // composer sees it first (it listens in the capture phase), so without this
    // Enter would send the draft mid-edit and ArrowUp would swap it for a past
    // prompt while the writer is typing in a column.
    const target = e.target;
    if (
      target instanceof HTMLElement &&
      target.isContentEditable &&
      target.closest('.cm-md-tableframe') !== null
    ) {
      // The draft's formatting shortcuts mean nothing in a cell, and letting
      // them bubble would reach the app's own window-level bindings.
      if ((e.metaKey || e.ctrlKey) && ['b', 'i', 'e'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (menuOpen) {
      const moveHighlight = (delta: number) => {
        const count = menu.rows.length;
        setActiveRowKey(menuRowKey(menu.rows[(activeIndex + delta + count) % count]));
      };
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        moveHighlight(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        moveHighlight(-1);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        runMenuItem(menu.rows[activeIndex]);
        return;
      }
      const namedChip = e.key === ' ' ? chipNamedBy(trigger, menu) : null;
      if (namedChip) {
        e.preventDefault();
        e.stopPropagation();
        runMenuItem(namedChip);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        replaceTrigger('');
        return;
      }
    }
    if (e.key === 'Backspace' && caretAtStart()) {
      const lastSelection = composerSelections.at(-1);
      const attachments =
        input === '' &&
        (hasAttachmentChips || designMarks.length > 0 || libraryArtifacts.length > 0);
      if (lastSelection || attachments) {
        e.preventDefault();
        e.stopPropagation();
        if (lastSelection) lastSelection.onRemove();
        else removeLastAttachment();
        return;
      }
    }
    // Draft formatting shortcuts. These belong to the draft while it is
    // focused, so they are consumed here instead of bubbling to the app's
    // window-level shortcuts, which deliberately leave Cmd+B alone.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
      const formatKey = e.key.toLowerCase();
      if (formatKey === 'b' || formatKey === 'i' || formatKey === 'e') {
        e.preventDefault();
        e.stopPropagation();
        applyFormat(formatKey === 'b' ? 'bold' : formatKey === 'i' ? 'italic' : 'inlineCode');
        return;
      }
    }
    // Shell-style history recall. ArrowUp starts only from the top of the field
    // (so it doesn't hijack caret movement in a multi-line draft); once in
    // history, arrows step through past prompts and ArrowDown exits at the draft.
    const plain = !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey;
    if (e.key === 'ArrowUp' && plain && promptHistory.length > 0) {
      if (historyIndex !== null || caretAtStart()) {
        e.preventDefault();
        e.stopPropagation();
        if (historyIndex === null) draftBeforeHistory.current = input;
        const nextIndex =
          historyIndex === null ? promptHistory.length - 1 : Math.max(0, historyIndex - 1);
        setHistoryIndex(nextIndex);
        const text = promptHistory[nextIndex];
        setInput(text);
        pendingCaret.current = text.length;
        return;
      }
    }
    if (e.key === 'ArrowDown' && plain && historyIndex !== null) {
      e.preventDefault();
      e.stopPropagation();
      const text =
        historyIndex >= promptHistory.length - 1
          ? draftBeforeHistory.current
          : promptHistory[historyIndex + 1];
      setHistoryIndex(historyIndex >= promptHistory.length - 1 ? null : historyIndex + 1);
      setInput(text);
      pendingCaret.current = text.length;
      return;
    }
    // Shift+Enter and Alt+Enter break the line instead of sending; both fall
    // through to the editor's newline binding, which continues a list or quote.
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const enterMode: SubmitMode = state.liveEnterBehavior;
      const otherMode: SubmitMode = enterMode === 'steer' ? 'queue' : 'steer';
      void handleSubmit(e.metaKey || e.ctrlKey ? otherMode : enterMode);
    }
  };

  const viewerImage = imageAttachments.images.find((i) => i.id === viewerImageId) ?? null;
  // Files attached as paths (the @ menu, the picker, or a queued prompt brought
  // back for editing) show as thumbnails when they are displayable images, so a
  // pasted image looks the same before queueing and after reopening it.
  const { images: attachedImagePaths, files: attachedDocumentPaths } =
    partitionImagePaths(attachedFiles);
  const viewerSrc = viewerPath === null ? null : imageSrc(viewerPath, cwd);
  // The "Start in" repo/worktree/branch row only applies while drafting a brand
  // new chat; it renders as the top section of the composer card.
  const showStartIn =
    !activeSession && !missionPreview && (!!cwd || projectDraft || designComposer);
  const enterSteers = state.liveEnterBehavior === 'steer';
  // A phone's line has no room for the menu hint, and no keyboard to type it.
  const menuHint = phone ? '' : '  (/ for skills, @ for files)';
  let chatPlaceholder =
    placeholder ??
    (designComposer
      ? 'Describe a change to the design…'
      : `What would you like to work on?${menuHint}`);
  if (isSpecMode)
    chatPlaceholder = phone ? 'Describe what to build…' : 'Describe what to build in spec mode...';
  if (projectDraft) chatPlaceholder = `What should this project get done?${menuHint}`;
  const promptPlaceholder = missionPreview
    ? activeSession
      ? targetChildSessionId
        ? 'Steer the selected child session…'
        : 'Direct the orchestrator…'
      : 'Describe the mission objective…'
    : chatPlaceholder;
  const hasContent =
    input.trim().length > 0 ||
    visualizeSelected ||
    activeSkills.length > 0 ||
    attachedFiles.length > 0 ||
    fileAttachments.files.length > 0 ||
    imageAttachments.images.length > 0 ||
    libraryArtifacts.length > 0 ||
    sideChatReplies.length > 0;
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
  /* Starts a project's lead under this composer's clientRef, so it opens like
     any chat started here. A worktree the start cut becomes the draft's folder
     first, so a retry after a failure reuses it instead of cutting another. */
  const startProject = (
    clientRef: string,
    project: {
      title: string;
      prompt: string;
      dir: string;
      selectedDir: string;
      draft: AppState['draftChat'];
    },
    onFailed: () => void,
  ) => {
    // Only the draft this start came from moves onto the worktree it cut; one
    // the user has since replaced or left stays as it is.
    const now = store.getState();
    if (
      project.dir &&
      project.dir !== project.selectedDir &&
      now.activeAppSessionId === null &&
      now.draftChat === project.draft
    ) {
      dispatch({ type: 'SET_DRAFT_WORKSPACE', cwd: project.dir, executionMode: 'local' });
    }
    createProject(
      {
        title: project.title,
        prompt: project.prompt,
        provider: draftProvider,
        ...draftModelSettings,
        autonomy: draftAutonomy,
        ...(project.dir ? { cwd: project.dir } : {}),
      },
      clientRef,
    )
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        dispatch({ type: 'SESSION_CREATE_FAILED', clientRef, message });
        toast.error(`The project could not start: ${message}`);
        onFailed();
      })
      .finally(() => {
        releaseProjectStart(clientRef);
      });
  };

  // The orb: talk to the chat that is open, or start one and talk to that. A
  // chat created this way opens with no prompt, so the first request is the
  // spoken one.
  const startHere = () => {
    if (activeSession) {
      voice.openOn(activeSession.appSessionId);
      return;
    }
    if (voiceAwaiting.current || (projectDraft && projectStartRef.current)) return;
    const clientRef = newClientRef();
    voiceAwaiting.current = { clientRef, registered: false };
    if (projectDraft) projectStartRef.current = clientRef;
    const draftAtStart = store.getState().draftChat;
    const originHoldId = holdComposeOrigin();
    void (async () => {
      // Named for now by when it started; the first thing said in it renames it.
      const placeholder = `${projectDraft ? 'Voice project' : 'Voice chat'} ${new Date().toLocaleTimeString(
        [],
        { hour: '2-digit', minute: '2-digit' },
      )}`;
      const preparation = await prepareDraftCwd(draftAtStart?.cwd ?? '', clientRef, placeholder);
      if (!preparation.ok) {
        voiceAwaiting.current = null;
        releaseProjectStart(clientRef);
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
      if (projectDraft) {
        // The lead is briefed by its first prompt, which a spoken goal never
        // reaches, so it starts on a turn that asks for the goal instead.
        startProject(
          clientRef,
          {
            title: placeholder,
            prompt: VOICE_PROJECT_TASK,
            dir: preparation.path,
            selectedDir: draftAtStart?.cwd ?? '',
            draft: draftAtStart,
          },
          () => {
            voiceAwaiting.current = null;
          },
        );
        return;
      }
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
        releaseProjectStart(clientRef);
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

  // A question covers the field and holds focus; once it settles the card is
  // gone, so the caret comes back here unless the user has moved elsewhere.
  const questionCoversField = state.questionPending && !voiceCoversComposer;
  const questionCoveredField = useRef(questionCoversField);
  useEffect(() => {
    const settled = questionCoveredField.current && !questionCoversField;
    questionCoveredField.current = questionCoversField;
    if (settled && document.activeElement === document.body) editorRef.current?.focus();
  }, [questionCoversField]);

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
      title={
        appUpdateInstalling
          ? 'Installing DROIDEX update'
          : runtimeReady
            ? 'This child transcript is read-only'
            : 'Agent runtime is unavailable'
      }
      enterSteers={enterSteers}
      hintOpen={sendHintOpen}
      touch={touch}
      onHintOpenChange={setSendHintOpen}
      onSend={() => void handleSubmit(enterSteers ? 'steer' : 'queue')}
      onSubmitMode={(mode) => void handleSubmit(mode)}
      onStop={() => {
        if (activeSession)
          interruptVisibleSession(activeSession.appSessionId, targetChildSessionId);
      }}
    />
  );

  // The side the composer's pickers open on: toward the room it has.
  const pickerSide = centered ? 'bottom' : 'top';
  // Mission Control picks a model per role and an exact child its own, each
  // with its effort beside it, so neither has the chat's reasoning chip.
  const editsRoles = missionPreview || childSettingsTarget !== undefined;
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
  } else if (voiceHere || stopBesideSend) {
    fieldStyle = TWO_ACTION_ROW_FIELD;
    fieldInsets = TWO_ACTION_ROW_FIELD_INSETS;
  }

  // Autonomy: read-only for a targeted child, live control for an open session,
  // draft override before a session exists.
  const autonomyControl = targetChild ? (
    <span
      className="flex h-control-sm shrink-0 items-center px-2.5 text-label text-muted"
      title={
        targetChild.autonomy
          ? `Child session autonomy: ${AUTONOMY_LABELS[targetChild.autonomy]}`
          : 'Child autonomy is managed by the provider until the session is opened'
      }
    >
      <span>
        {targetChild.autonomy ? AUTONOMY_LABELS[targetChild.autonomy] : 'Provider managed'}
      </span>
    </span>
  ) : !showsAutonomy ? null : activeSession ? (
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
  ) : (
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
        title={
          childSettingsTarget
            ? `${childSettingsTarget.label} · ${childSettingsReadinessLabel(childSettingsTarget.readiness)}`
            : missionPreview
              ? 'Configure orchestrator / worker / validator models'
              : 'Select chat model'
        }
      >
        {childSettingsTarget ? (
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
        ) : missionPreview ? (
          <>
            <SlidersHorizontal className="size-icon-sm shrink-0" />
            <span>Models</span>
          </>
        ) : (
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
        )}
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
  // Touch keeps Stop beside a draft's Send, side by side. A tap on either
  // leaves the field focused, so the keyboard stays up between messages.
  const actionSlot = (
    <div
      ref={scheduleAnchorRef}
      onMouseDown={(event) => {
        if (touch) event.preventDefault();
      }}
      className={
        stopBesideSend
          ? 'absolute bottom-2.5 right-2.5 flex items-center gap-2'
          : 'absolute bottom-2.5 right-2.5'
      }
    >
      {stopBesideSend && (
        <StopBesideSend
          onStop={() => {
            if (activeSession)
              interruptVisibleSession(activeSession.appSessionId, targetChildSessionId);
          }}
        />
      )}
      {voiceHere ? (
        <Suspense fallback={null}>
          <VoiceComposerControls />
        </Suspense>
      ) : canStartVoice ? (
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
      ) : (
        sendButton
      )}
    </div>
  );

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
        // The composer is the transcript column (42rem) plus its own text inset
        // on each side (16px content padding, 6px editor line padding = 22px),
        // so the text you type starts on the same edge as the messages above it.
        className={`relative mx-auto min-w-0 ${compact ? 'max-w-4xl' : ''}`}
        style={compact ? undefined : { maxWidth: 'calc(42rem + 44px)' }}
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
          />

          {missionPreview ? (
            <div
              className="absolute -top-5 left-1 flex items-center gap-1.5 text-caption font-medium"
              style={{ color: ACCENT }}
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: ACCENT }} />
              Mission preview
            </div>
          ) : isSpecMode ? (
            <div className="absolute -top-5 left-1 text-caption font-medium text-warning">
              SPEC MODE
            </div>
          ) : null}

          <QueuedPrompts
            queue={queue}
            usageLimit={usageLimit}
            workspaceRoot={cwd}
            onReorder={reorderQueue}
            onEdit={editQueuedInComposer}
            onRemove={removeQueued}
          />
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
          <div className="relative z-0 mx-10 -mb-3 min-w-0 rounded-t-xl bg-surface px-4 pb-4 pt-1.5 shadow-sm">
            <StartInBar />
          </div>
        )}

        {/* Design reads the plan from the status line instead. Dock lines are
            composer attachments, so they leave while a question owns the field.
            Keyed by chat so switching sessions swaps dock height on frame 1
            instead of holding the old session's exit animation over the new chat. */}
        {!designComposer && !questionCoversField && (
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
          className={`relative z-10 rounded-xl ${
            questionCoversField
              ? 'bg-surface shadow-sm'
              : 'bg-elevated dark:focus-within:bg-gradient-to-b dark:focus-within:from-text/5 dark:focus-within:to-text/5'
          }`}
        >
          <InlineInteractions
            appSessionId={appSessionId}
            questions={!voiceCoversComposer}
            questionSurface="composer"
          />
          {!questionCoversField &&
            (hasAttachmentChips || designMarks.length > 0 || libraryArtifacts.length > 0) && (
              <ComposerAttachments
                libraryArtifacts={libraryArtifacts}
                onOpenLibraryArtifact={(item) => {
                  dispatch({
                    type: 'OPEN_LIBRARY',
                    tab: 'artifacts',
                    artifactId: item.artifact.id,
                  });
                }}
                onRemoveLibraryArtifact={(artifactId) => {
                  removeStagedLibraryArtifact(draftKey, artifactId);
                }}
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
                  setViewerImageId(image.id);
                }}
                onRemoveImage={removeImage}
                onRemoveFile={fileAttachments.remove}
                onOpenPath={setViewerPath}
                onRemovePath={removeAttachedPath}
              />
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
                className="shrink-0 px-2.5 py-1.5 rounded-md text-label text-bg transition-opacity hover:opacity-90"
                style={{ background: ACCENT }}
              >
                Set High and start
              </button>
              <button
                onClick={() => {
                  setMissionAutonomyGateOpen(false);
                }}
                className="shrink-0 px-2 py-1.5 rounded-md text-label text-muted hover:text-primary transition-colors"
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
                <div className="text-body-lg text-muted/50" style={FIELD_FALLBACK_STYLE}>
                  {promptPlaceholder}
                </div>
              }
            >
              <ComposerEditor
                ref={editorRef}
                value={input}
                ariaLabel="Prompt"
                placeholder={composerSelections.length > 0 ? '' : promptPlaceholder}
                leadPx={fieldInsets.leadPx}
                trailPx={fieldInsets.trailPx}
                indentPx={selectionsIndent}
                skillNames={skillNames}
                onChange={editDraft}
                onCaret={setCaret}
                onKeyDown={handleKeyDown}
                onContextMenu={(event) => {
                  preloadSelectionMenu();
                  draftEditing.openMenu(event);
                }}
                onPasteFiles={addComposerFiles}
                onReady={() => {
                  setEditorReady(true);
                }}
              />
            </Suspense>
            {/* On a phone the chips share the +'s row under the draft, up to the
                send; a narrow row drops the autonomy label first, then the
                model name truncates. */}
            <div
              className={
                phone
                  ? `absolute bottom-3 left-2 flex min-w-0 items-center gap-1 ${actionsWide ? 'right-24' : 'right-12'}`
                  : 'absolute bottom-3 left-2 flex'
              }
            >
              <AddMenu
                open={addMenuOpen}
                onOpenChange={setAddMenuOpen}
                visualizeSelected={visualizeSelected}
                specMode={isSpecMode}
                onAttachFiles={() => {
                  void handleAttachFiles();
                }}
                onToggleVisualize={() => {
                  setVisualizeSelected(!visualizeSelected);
                }}
                commands={slashCommands}
                catalog={catalog}
                // What it adds lands at the caret, as if typed there.
                onPickRow={(row) => {
                  // A harness reads a command only at the start of the prompt.
                  const caret = editorRef.current?.selection().end ?? input.length;
                  const at = row.kind === 'command' ? 0 : caret;
                  runCatalogRow(row, { start: at, end: at });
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
                  {modelPicker}
                  {!editsRoles && (
                    <ReasoningChip
                      compact
                      appSessionId={appSessionId}
                      model={chipModel}
                      effort={primaryReasoning}
                      provider={composerProvider}
                      placement={`${pickerSide}-end`}
                    />
                  )}
                </>
              )}
            </div>
            {actionSlot}
          </div>
        </div>

        {/* The rest sits in one quiet row under the field that never wraps: the
            design system and library names give way first, then the autonomy
            label, never the model's. */}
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
            <div ref={modelControlsRef} className="ml-auto flex shrink-0 items-center gap-1">
              {modelPicker}
              {!editsRoles && (
                <ReasoningChip
                  appSessionId={appSessionId}
                  model={chipModel}
                  effort={primaryReasoning}
                  provider={composerProvider}
                  placement={`${pickerSide}-end`}
                />
              )}
            </div>
          </div>
        )}
      </div>

      {viewerImage && (
        <Suspense fallback={null}>
          <ImageViewerModal
            image={viewerImage}
            onClose={() => {
              setViewerImageId(null);
            }}
            onCrop={imageAttachments.applyCrop}
          />
        </Suspense>
      )}
      {viewerPath !== null && viewerSrc !== null && (
        <ImageLightbox
          src={viewerSrc}
          label={viewerPath}
          onClose={() => {
            setViewerPath(null);
          }}
        />
      )}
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
