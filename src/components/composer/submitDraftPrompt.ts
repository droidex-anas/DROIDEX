import { canvasIntentForDraft } from '../../features/canvas/canvasChatIntent';
import { NEW_CANVAS_KEY, oweCreatedCanvasChoice } from '../../features/canvas/designSystemChoices';
import { oweCreatedCanvasSeed } from '../../features/canvas/librarySeed';
import type {
  CanvasTurnContext,
  Autonomy,
  LibraryAttachmentRef,
  ProviderKind,
  ProviderMention,
  ResponseFormat,
} from '@droidex/protocol';
import type { Action, AppState, CanvasDraft } from '../../hooks/useStore';
import { missionStartAllowed } from '../../lib/autonomy';
import { draftChatTitle } from '../../lib/chatMetadata';
import { promptWords } from '../../lib/promptContents';
import type { ChatWorkingDirectoryResult } from '../../lib/chatWorkspace';
import { createSession, newClientRef } from '../../lib/commands';
import { compactionSettingsSnapshot } from '../../lib/compactionSettings';
import { promptTools } from '../../lib/appTools';
import { pickDirectory } from '../../lib/desktop';
import { markGitTurnStart } from '../../lib/git';
import { commitOwnedAttachments } from './commitOwnedAttachments';

export interface TurnStartingFeedback {
  start: (clientRef?: string) => void;
  stop: () => void;
  armTimeout: () => void;
  trackPending: (clientRef: string) => void;
}

export type DraftMode =
  | {
      kind: 'mission';
      agents: AppState['agentConfig'];
      autonomy: Autonomy;
      openAutonomyGate: () => void;
    }
  | { kind: 'chat'; interactionMode: 'spec' | 'auto' };

export interface DraftPromptTarget {
  cwd: string | undefined;
  mode: DraftMode;
  compactionModel: AppState['compactionModel'];
  compactionSettingsInput: Parameters<typeof compactionSettingsSnapshot>[0];
  draftAutonomy: Autonomy;
  draftProvider: ProviderKind;
  draftModelSettings: Pick<
    Parameters<typeof createSession>[0],
    'modelId' | 'reasoningEffort' | 'ultracode' | 'fastMode' | 'contextWindowTokens'
  >;
  prepareDraftCwd: (
    dir: string,
    clientRef: string,
    title: string,
  ) => Promise<ChatWorkingDirectoryResult>;
}

interface DraftPrompt {
  displayText: string;
  skillNames: string[];
  allFiles: string[];
  composed: string;
  /** The user typed all of it. */
  typed?: true;
  mentions: ProviderMention[];
  libraryAttachments?: LibraryAttachmentRef[];
  responseFormat: ResponseFormat | undefined;
  canvasContext: CanvasTurnContext | undefined;
  canvasKey: string | null;
  /** The Canvas the draft was on when it was sent. */
  canvas: CanvasDraft | undefined;
}

interface SubmitDraftPrompt {
  prompt: DraftPrompt;
  ownedAttachmentPaths: string[];
  target: DraftPromptTarget;
  turnStarting: TurnStartingFeedback;
  originHoldId: string | null;
  dispatch: (action: Action) => void;
  updateInterruptedSubmit: () => boolean;
  clearAfterSubmit: () => void;
}

export async function submitDraftPrompt({
  prompt: {
    displayText,
    skillNames,
    allFiles,
    composed,
    typed,
    mentions,
    libraryAttachments,
    responseFormat,
    canvasContext,
    canvasKey,
    canvas,
  },
  target: {
    cwd,
    mode,
    compactionModel,
    compactionSettingsInput,
    draftAutonomy,
    draftProvider,
    draftModelSettings,
    prepareDraftCwd,
  },
  turnStarting,
  originHoldId,
  ownedAttachmentPaths,
  dispatch,
  updateInterruptedSubmit,
  clearAfterSubmit,
}: SubmitDraftPrompt): Promise<void> {
  const { text: words, tools } = promptTools(promptWords(displayText));
  const registerFirstTurn = async (
    clientRef: string,
    draftCanvas?: CanvasDraft,
  ): Promise<boolean> => {
    if (updateInterruptedSubmit()) {
      turnStarting.stop();
      return false;
    }
    if (!(await commitOwnedAttachments(ownedAttachmentPaths))) {
      turnStarting.stop();
      return false;
    }
    if (updateInterruptedSubmit()) {
      turnStarting.stop();
      return false;
    }
    turnStarting.trackPending(clientRef);
    dispatch({
      type: 'SET_PENDING_COMPOSE',
      clientRef,
      text: displayText,
      skills: skillNames,
      files: allFiles,
      originHoldId,
      canvas: draftCanvas,
    });
    return true;
  };

  const sessionOptions = (clientRef: string, dir: string, title: string, autonomy: Autonomy) => ({
    clientRef,
    cwd: dir,
    title,
    goal: composed,
    ...(typed ? { typed } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    ...(libraryAttachments && libraryAttachments.length > 0 ? { libraryAttachments } : {}),
    provider: draftProvider,
    autonomy,
    ...draftModelSettings,
    compactionModel: compactionModel === 'current-model' ? undefined : compactionModel,
    ...compactionSettingsSnapshot(compactionSettingsInput),
    ...(responseFormat ? { responseFormat } : {}),
  });
  const createFirstSession = (options: () => Parameters<typeof createSession>[0]) => {
    try {
      createSession(options());
      turnStarting.armTimeout();
    } catch (error) {
      turnStarting.stop();
      console.error('[PromptInput] createSession failed:', error);
    }
  };

  if (mode.kind === 'mission') {
    const { autonomy, agents } = mode;
    // Missions run unattended, so starting one below High is blocked until
    // the user explicitly chooses High — the app never elevates silently.
    if (!missionStartAllowed(autonomy)) {
      mode.openAutonomyGate();
      return;
    }
    const selectedDir = cwd ?? (await pickDirectory());
    if (!selectedDir || updateInterruptedSubmit()) return;
    const { worker, validator } = agents;
    const clientRef = newClientRef();
    const title = draftChatTitle(words) || skillNames[0] || 'Mission';
    turnStarting.start(clientRef);
    const preparation = await prepareDraftCwd(selectedDir, clientRef, title);
    if (!preparation.ok) {
      turnStarting.stop();
      return;
    }
    const dir = preparation.path;
    await markGitTurnStart(dir, clientRef);
    if (!(await registerFirstTurn(clientRef))) return;
    clearAfterSubmit();
    createFirstSession(() => ({
      ...sessionOptions(clientRef, dir, title, autonomy),
      sessionPurpose: 'mission-control',
      interactionMode: 'agi',
      workerModel: worker.modelId,
      workerReasoning: worker.reasoning,
      validatorModel: validator.modelId,
      validatorReasoning: validator.reasoning,
    }));
    return;
  }

  const selectedDir = cwd ?? '';
  const clientRef = newClientRef();
  const title = draftChatTitle(words) || skillNames[0] || (tools.at(0)?.name ?? 'Chat');
  turnStarting.start(clientRef);
  const preparation = await prepareDraftCwd(selectedDir, clientRef, title);
  if (!preparation.ok) {
    turnStarting.stop();
    return;
  }
  const dir = preparation.path;
  if (dir) await markGitTurnStart(dir, clientRef);
  if (!(await registerFirstTurn(clientRef, canvas))) return;
  clearAfterSubmit();
  createFirstSession(() => {
    if (canvasKey === NEW_CANVAS_KEY) {
      oweCreatedCanvasChoice(clientRef);
      oweCreatedCanvasSeed(clientRef);
    }
    return {
      ...sessionOptions(clientRef, dir, title, draftAutonomy),
      canvas: canvasIntentForDraft(canvas ?? null, displayText, clientRef),
      ...(canvasContext ? { canvasContext } : {}),
      sessionPurpose: 'chat',
      interactionMode: mode.interactionMode,
    };
  });
  return;
}
