import type { SdkMcpServer } from '@factory/droid-sdk/node';

import { MCP_SERVER_DESCRIPTIONS } from '../deferredTools.js';
import { RawArgsMcpServer } from '../mcpToolUtils.js';
import type { ProjectService } from './ProjectService.js';
import { leadTools, type LeadToolPort } from './leadTools.js';
import {
  PROJECT_MCP_SERVER_NAME,
  PROJECT_ROLE_DESCRIPTIONS,
  projectToolRefusal,
  type ProjectRole,
} from './projectMcpPolicy.js';
import type { PullRequestPort } from './pullRequests.js';
import { rescueTools, type RescueToolPort } from './rescueTools.js';
import { workerTools, type WorkerToolPort } from './workerTools.js';

export function createProjectMcpServer(
  caller: ProjectRole & { role: 'lead' },
  projects: ProjectService,
  port: LeadToolPort,
  pullRequests: PullRequestPort,
): ProjectMcpServer;
export function createProjectMcpServer(
  caller: ProjectRole & { role: 'worker' },
  projects: ProjectService,
  port: WorkerToolPort,
): ProjectMcpServer;
export function createProjectMcpServer(
  caller: ProjectRole & { role: 'rescue' },
  projects: ProjectService,
  port: RescueToolPort,
): ProjectMcpServer;
export function createProjectMcpServer(
  caller: ProjectRole,
  projects: ProjectService,
  port?: LeadToolPort | WorkerToolPort | RescueToolPort,
  pullRequests?: PullRequestPort,
) {
  if (caller.role === 'rescue' && port && 'transcript' in port)
    return new ProjectMcpServer(
      caller,
      rescueTools(caller.projectId, caller.taskId, projects, port),
    );
  if (caller.role === 'worker' && port && 'currentAttempt' in port)
    return new ProjectMcpServer(
      caller,
      workerTools(caller.projectId, caller.taskId, caller.workerId, projects, port),
    );
  if (caller.role === 'lead' && port && 'worker' in port && pullRequests)
    return new ProjectMcpServer(caller, leadTools(caller.projectId, projects, port, pullRequests));
  throw new Error('The Project tool port must match the session role.');
}

// The lead tools strict-parse their raw arguments themselves, so they ride the
// shared raw-args listener; an unknown tool name hears the Project refusal.
class ProjectMcpServer extends RawArgsMcpServer {
  constructor(caller: ProjectRole, tools: SdkMcpServer['tools']) {
    super(
      {
        name: PROJECT_MCP_SERVER_NAME,
        tools,
        instructions:
          PROJECT_ROLE_DESCRIPTIONS[caller.role] ??
          MCP_SERVER_DESCRIPTIONS.get(PROJECT_MCP_SERVER_NAME),
      },
      (toolName) => projectToolRefusal(caller, toolName),
    );
  }
}
