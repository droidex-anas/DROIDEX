import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';
import type { ProjectToolSet, SessionSummary } from '@droidex/protocol';

import type { ProjectRole } from './projectMcpPolicy.js';
import type { ProjectRecord } from './types.js';

const ROLES = ['lead', 'worker', 'rescue'] as const;
const TOOL_SETS: Record<ProjectRole['role'], ProjectToolSet> = {
  lead: 'lead-6',
  worker: 'worker-5',
  rescue: 'rescue-1',
};

export function projectToolSet(role: ProjectRole['role']): ProjectToolSet {
  return TOOL_SETS[role];
}

/** The role a session was given its Project tools for, read from its summary. */
export function projectToolRole(
  session: Pick<SessionSummary, 'projectTools'>,
): ProjectRole['role'] | undefined {
  const { projectTools } = session;
  if (!projectTools) return undefined;
  return ROLES.find((role) => projectTools.startsWith(`${role}-`));
}

/** The `droidex-project` server one session is served; a listener except on Codex. */
export type ProjectMcpServerResource = SdkMcpServer & {
  start(): Promise<McpServerConfig>;
  close(): Promise<void>;
};

export interface ProjectSessionRef {
  readonly id: string;
  readonly clientRef?: string;
  isCurrent(): boolean;
}

export interface WorkerPortUse {
  extraEnv: Readonly<Record<string, string>>;
  release: () => void;
}

/** How the session layer learns a session's Project role and gets the tools for it. */
export interface ProjectSessionTools {
  /**
   * The role comes from the chat's launch while it opens, and from Project
   * membership after. `session.id` is read when a tool runs, because a new
   * chat learns its id only after its servers start.
   */
  serve(session: ProjectSessionRef): Promise<
    | {
        caller: ProjectRole;
        server: ProjectMcpServerResource;
        retainWorkerPorts?: () => Promise<WorkerPortUse | undefined>;
      }
    | undefined
  >;
  /** Whether a turn the chat was running when DROIDEX stopped may continue on its own. */
  mayContinue(appSessionId: string, projectTools: ProjectToolSet): Promise<boolean>;
  /** Why the Project worker cannot take a manual turn. */
  refusedTurn(appSessionId: string, projectTools: ProjectToolSet): string | undefined;
  /** The user typed into a chat; a lead may pass these words on as the user's. */
  heardUser(appSessionId: string, text: string, kind: 'turn' | 'steer'): void;
}

/** Archived Projects grant no tools. Their worker chats remain history-only. */
export function roleByMembership(
  records: readonly Readonly<ProjectRecord>[],
  appSessionId: string,
): ProjectRole | undefined {
  if (!appSessionId) return undefined;
  for (const record of records) {
    if (record.archivedAt !== undefined) continue;
    if (record.lead.appSessionId === appSessionId) return { projectId: record.id, role: 'lead' };
    for (const task of record.tasks) {
      if (task.rescue?.appSessionId === appSessionId)
        return { projectId: record.id, role: 'rescue', taskId: task.id };
      const worker = task.workers.find((entry) => entry.appSessionId === appSessionId);
      if (worker)
        return { projectId: record.id, role: 'worker', taskId: task.id, workerId: worker.id };
    }
  }
  return undefined;
}
