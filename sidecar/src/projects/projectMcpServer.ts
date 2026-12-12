import type { SdkMcpServer } from '@factory/droid-sdk/node';

import { RawArgsMcpServer } from '../mcpToolUtils.js';
import type { ProjectService } from './ProjectService.js';
import { leadTools, type LeadToolPort } from './leadTools.js';
import {
  PROJECT_MCP_SERVER_NAME,
  projectToolRefusal,
  type ProjectRole,
} from './projectMcpPolicy.js';
import type { PullRequestPort } from './pullRequests.js';

export function createProjectMcpServer(
  caller: ProjectRole,
  projects: ProjectService,
  port: LeadToolPort,
  pullRequests: PullRequestPort,
) {
  const tools =
    caller.role === 'lead' ? leadTools(caller.projectId, projects, port, pullRequests) : [];
  return new ProjectMcpServer(caller, tools);
}

// The lead tools strict-parse their raw arguments themselves, so they ride the
// shared raw-args listener; an unknown tool name hears the Project refusal.
class ProjectMcpServer extends RawArgsMcpServer {
  constructor(caller: ProjectRole, tools: SdkMcpServer['tools']) {
    super({ name: PROJECT_MCP_SERVER_NAME, tools }, (toolName) =>
      projectToolRefusal(caller, toolName),
    );
  }
}
