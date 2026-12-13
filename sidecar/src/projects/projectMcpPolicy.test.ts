import assert from 'node:assert/strict';
import test from 'node:test';

import { projectToolSet, projectToolRole } from './projectSessionTools.js';
import {
  PROJECT_MCP_SERVER_NAME,
  WORKER_TOOL_NAMES,
  projectToolRefusal,
  shouldAutoApproveProjectTool,
} from './projectMcpPolicy.js';

test('only the worker can request a user gate', () => {
  assert.ok(WORKER_TOOL_NAMES.includes('request_gate'));
  assert.ok(shouldAutoApproveProjectTool(PROJECT_MCP_SERVER_NAME, 'request_gate', 'worker'));
  assert.ok(!shouldAutoApproveProjectTool(PROJECT_MCP_SERVER_NAME, 'request_gate', 'lead'));
  assert.equal(
    projectToolRefusal({ role: 'lead', projectId: 'project' }, 'request_gate'),
    'request_gate is a worker tool; this session is the lead.',
  );
});

test('lead-3 is the current lead tool set', () => {
  assert.equal(projectToolSet('lead'), 'lead-3');
  assert.equal(projectToolRole({ projectTools: 'lead-2' }), undefined);
  assert.equal(projectToolRole({ projectTools: 'lead-3' }), 'lead');
});

for (const tool of ['route', 'check_limits', 'resolve_task']) {
  test(`${tool} belongs only to the Project lead`, () => {
    assert.ok(shouldAutoApproveProjectTool(PROJECT_MCP_SERVER_NAME, tool, 'lead'));
    for (const role of ['worker', 'rescue'] as const) {
      assert.ok(!shouldAutoApproveProjectTool(PROJECT_MCP_SERVER_NAME, tool, role));
      assert.equal(
        projectToolRefusal({ role, projectId: 'project', taskId: 'T1', workerId: 'W1' }, tool),
        `${tool} is a lead tool; this session is the ${role} on T1.`,
      );
    }
  });
}
