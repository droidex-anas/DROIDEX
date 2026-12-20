import assert from 'node:assert/strict';
import test from 'node:test';
import { PROJECT_TOOL_SETS } from '@droidex/protocol';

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

test('new chats use current Project tools while persisted versions retain their role', () => {
  assert.equal(projectToolSet('lead'), 'lead-6');
  assert.equal(projectToolSet('worker'), 'worker-5');
  assert.equal(projectToolSet('rescue'), 'rescue-1');
  for (const projectTools of PROJECT_TOOL_SETS)
    assert.equal(projectToolRole({ projectTools }), projectTools.split('-')[0]);
  assert.equal(projectToolRole({}), undefined);
});

for (const tool of ['route', 'check_limits', 'resolve_task', 'library_search']) {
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
