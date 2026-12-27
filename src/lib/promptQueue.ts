import { componentLabels, type ComponentPin } from '../features/canvas/componentPins';
import type { ElementPin } from '../features/canvas/elementPins';
import type { FramePin } from '../features/canvas/framePins';
import type { StagedLibraryArtifact } from '../features/library/stagedLibraryArtifacts';
import type {
  CanvasTurnContext,
  BrowserTranscriptReference,
  DesignReference,
  ProviderMention,
  TranscriptEvent,
} from '@droidex/protocol';

export interface QueuedPrompt {
  id: string;
  text: string;
  /** The user typed all of it. */
  typed?: true;
  skills: string[];
  files: string[];
  /** Catalog rows the harness receives beside the text rather than inside it. */
  mentions?: ProviderMention[];
  /** The staged rows' catalog identities, so editing restores the same chips. */
  rowKeys?: string[];
  sideChatReplies?: string[];
  /** Canvas frames pinned to this request, as they were when it was queued. */
  framePins?: readonly FramePin[];
  /** The elements Design pointed it at, as they were when it was queued. */
  elementPins?: readonly ElementPin[];
  /** The kit components it tags, as they were when it was queued. */
  componentPins?: readonly ComponentPin[];
  /** Its Library files, at the versions they were attached at. */
  libraryArtifacts?: readonly StagedLibraryArtifact[];
  /** What it runs under, fixed when it was queued: a later kit choice reaches only later prompts. */
  canvasContext?: CanvasTurnContext;
  design?: { references: DesignReference[] };
  /** The user took the simulator's picture out of it. */
  withoutSimulator?: true;
}

export const newQueueId = () => `q-${String(Date.now())}-${Math.random().toString(36).slice(2, 7)}`;

export interface PromptQueueDeliveryGuard {
  run: (deliver: () => Promise<void>) => Promise<void>;
}

export function createPromptQueueDeliveryGuard(): PromptQueueDeliveryGuard {
  let activeDelivery: Promise<void> | null = null;
  let nextDelivery: (() => Promise<void>) | null = null;
  return {
    run(deliver) {
      nextDelivery = deliver;
      if (activeDelivery) return activeDelivery;
      activeDelivery = (async () => {
        let lastFailure: Error | undefined;
        while (nextDelivery) {
          const currentDelivery = nextDelivery;
          nextDelivery = null;
          try {
            await currentDelivery();
            lastFailure = undefined;
          } catch (error) {
            lastFailure = error instanceof Error ? error : new Error(String(error));
          }
        }
        if (lastFailure !== undefined) throw lastFailure;
      })().finally(() => {
        activeDelivery = null;
      });
      return activeDelivery;
    },
  };
}

/** The chips a prompt's bubble shows for what it carries beside its skills and files. */
export function promptChips(
  prompt: Pick<QueuedPrompt, 'sideChatReplies' | 'framePins' | 'componentPins'>,
): Pick<TranscriptEvent, 'sideChatReplies' | 'canvasFrames' | 'canvasComponents'> {
  return {
    ...(prompt.sideChatReplies ? { sideChatReplies: prompt.sideChatReplies } : {}),
    ...(prompt.framePins ? { canvasFrames: prompt.framePins.map((pin) => pin.name) } : {}),
    ...(prompt.componentPins ? { canvasComponents: componentLabels(prompt.componentPins) } : {}),
  };
}

/** A design prompt's bubble: its text, marks, and the skills, files and side-chat replies it carried. */
export function createLocalDesignTranscriptEvent(
  appSessionId: string,
  text: string,
  browserRefs: BrowserTranscriptReference[],
  carried: Pick<
    TranscriptEvent,
    'skills' | 'files' | 'sideChatReplies' | 'canvasFrames' | 'canvasComponents'
  >,
): TranscriptEvent {
  return {
    id: `local-design-${String(Date.now())}`,
    appSessionId,
    sourceSessionId: 'user',
    role: 'primary',
    ts: Date.now(),
    kind: 'text',
    text,
    author: 'user',
    skills: carried.skills,
    files: carried.files,
    ...(carried.sideChatReplies?.length ? { sideChatReplies: carried.sideChatReplies } : {}),
    ...(carried.canvasFrames?.length ? { canvasFrames: carried.canvasFrames } : {}),
    ...(carried.canvasComponents?.length ? { canvasComponents: carried.canvasComponents } : {}),
    browserRefs: browserRefs.length ? browserRefs : undefined,
  };
}
