import type { z } from 'zod/v3';
import type { DroidProfile, ProviderKind } from './providers.js';
import type { Autonomy, ContextWindowTokens, ReasoningEffort } from './sessions.js';
import type {
  projectDoneSchema,
  projectEventSchema,
  projectThreadSchema,
  projectTodoSchema,
  projectViewSchema,
  threadWaitSchema,
} from './wire/projects.js';

export interface ThreadInput {
  droidProfile?: DroidProfile;
  title: string;
  prompt: string;
  provider: ProviderKind;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  fastMode?: boolean;
  contextWindowTokens?: ContextWindowTokens;
  autonomy: Autonomy;
  cwd?: string;
}

export type ThreadWait = z.infer<typeof threadWaitSchema>;
export type ProjectThread = z.infer<typeof projectThreadSchema>;
export type ProjectTodo = z.infer<typeof projectTodoSchema>;

/** The main chat's word that the project's goal is achieved, and what it achieved. */
export type ProjectDone = z.infer<typeof projectDoneSchema>;
export type ProjectView = z.infer<typeof projectViewSchema>;

export type ProjectCommand =
  | { type: 'projects.list' }
  | { type: 'project.create'; requestId: string; input: ThreadInput; clientRef?: string }
  | {
      type: 'project.pause';
      requestId: string;
      projectId: string;
      paused: boolean;
      acknowledgeDelivery?: boolean;
    };

export type ProjectEvent = z.infer<typeof projectEventSchema>;
