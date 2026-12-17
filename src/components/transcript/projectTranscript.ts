import { createContext, type ComponentType } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ProjectToolLabel } from '../../lib/tools';
import type { FeedItem } from '../chatFeed';
import type { ProjectNotices } from './chatNoticeText';

/** How a Project chat tells its steps apart from an ordinary chat's. */
export interface ProjectSteps {
  /** The calls a Project chat leaves out: failures a later retry got past, and loading its own tools. */
  hiddenSteps: (
    events: readonly TranscriptEvent[],
    resultByCall: ReadonlyMap<TranscriptEvent, TranscriptEvent>,
    live: boolean,
  ) => ReadonlySet<TranscriptEvent>;
  /** Whether a Project chat leaves a feed item out: Droid's MCP notice, or a finished fold left empty by hidden steps. */
  hidesItem: (item: FeedItem) => boolean;
  /** A Project step said in one quiet sentence: a failure that stood, or tools it loaded. */
  quietStep: (call: TranscriptEvent, output: string, failed: boolean) => string | undefined;
}

export const ProjectTranscript = createContext<
  | (ProjectSteps & {
      labelTool: ProjectToolLabel;
      notices: ProjectNotices;
      Update: ComponentType<{ call: TranscriptEvent; result: TranscriptEvent | undefined }>;
      /** A task's name for the id a tool call carries. */
      taskName: (taskId: string) => string;
      /** What list_agents found: each task by name, its workers' faces and its state in words. */
      Agents: ComponentType<{ result: Record<string, unknown> }>;
      ReplyOutputs: ComponentType<{ id: string }>;
    })
  | null
>(null);
