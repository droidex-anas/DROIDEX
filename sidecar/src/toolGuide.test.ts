import assert from 'node:assert/strict';
import test from 'node:test';
import { MCP_SERVER_DESCRIPTIONS } from './deferredTools.js';
import { launchGuidance, mergeGuidance, toolGuide } from './toolGuide.js';

const guideFor = (...ownedMcpServerNames: string[]) => toolGuide({ ownedMcpServerNames }) ?? '';

test('the tool guide names only the servers a chat was given and stays short with all of them', () => {
  const ordinary = [...MCP_SERVER_DESCRIPTIONS.keys()].filter(
    (name) => name !== 'droidex-project' && name !== 'droidex-bot',
  );
  const connected = ['droidex-notion', 'droidex-linear', 'droidex-gmail'];
  const whole = guideFor(...ordinary, ...connected);
  assert.ok(Buffer.byteLength(whole) < 3_500, `${Buffer.byteLength(whole)} bytes`);
  for (const name of [...ordinary, ...connected]) assert.ok(whole.includes(name), name);

  const without = guideFor(...ordinary.filter((name) => name !== 'droidex-sessions'));
  assert.doesNotMatch(without, /session_|check_limits|sidebar/);
  assert.equal(toolGuide({}), undefined);

  const project = (projectRole: 'lead' | 'worker' | 'rescue') =>
    toolGuide({ ownedMcpServerNames: ['droidex-project'], projectRole }) ?? '';
  assert.match(project('lead'), /steer workers/);
  for (const role of ['worker', 'rescue'] as const)
    assert.doesNotMatch(project(role), /plan the goal|steer|set wakes|tell the user\./);
});

test('what an earlier launch told a stored chat gives way to the new, and the rest stays once', () => {
  const role = 'You lead this Project.';
  const told = (...parts: string[]) => [role, launchGuidance(...parts)].join('\n\n');
  const before = told('Memory: two facts.', guideFor('droidex-browser', 'droidex-library'));
  const after = told('Memory: one fact.', guideFor('droidex-browser'));
  assert.equal(mergeGuidance(before, before), before);
  assert.equal(mergeGuidance(before, after), after);
  assert.equal(mergeGuidance(before, ''), role);
});
