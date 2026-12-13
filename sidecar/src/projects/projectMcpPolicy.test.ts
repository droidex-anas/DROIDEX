import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PROJECT_MCP_SERVER_NAME,
  projectToolRefusal,
  shouldAutoApproveProjectTool,
} from './projectMcpPolicy.js';

for (const tool of ['route', 'check_limits']) {
  test(`${tool} belongs only to the Project lead`, () => {
    assert.ok(shouldAutoApproveProjectTool(PROJECT_MCP_SERVER_NAME, tool, 'lead'));
    for (const role of ['worker', 'rescue'] as const) {
      assert.ok(!shouldAutoApproveProjectTool(PROJECT_MCP_SERVER_NAME, tool, role));
      assert.equal(
        projectToolRefusal({ role, projectId: 'project', taskId: 'T1' }, tool),
        `${tool} is a lead tool; this session is the ${role} on T1.`,
      );
    }
  });
}
