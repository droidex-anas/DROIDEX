import assert from 'node:assert/strict';
import test from 'node:test';

import {
  editTeamLine,
  parseBrief,
  parsePlan,
  parseReport,
  parseTeam,
  parseTeamRouting,
  renderBrief,
  renderReport,
  type Brief,
  type Parsed,
} from './formats.js';

function problems<T>(parsed: Parsed<T>): string[] {
  assert.equal(parsed.ok, false, 'expected a refusal');
  return parsed.ok ? [] : parsed.problems;
}

function value<T>(parsed: Parsed<T>): T {
  if (!parsed.ok) assert.fail(parsed.problems.join('\n'));
  return parsed.value;
}

const task = (id: string, harness = 'droid', extra = '') =>
  `## ${id}: Task ${id}\nowner: builder\nharness: ${harness}\norder: 1\n${extra}done when: npm test passes\nassumptions: none\n`;

const plan = (...tasks: string[]) => `# PLAN\ngoal: Ship the release notes\n\n${tasks.join('\n')}`;

test('a plan reads its tasks, with values that run over several lines', () => {
  const parsed = value(
    parsePlan(
      plan(
        '## T1: Draft the notes\nowner: writer\nharness: claude\norder: 1\ndone when: the draft\n  owner: reads it aloud\nassumptions:\n- the changelog is current\n- dates are UTC\n',
        task('T2', 'codex', 'reviews: T1\n'),
      ),
    ),
  );
  assert.equal(parsed.goal, 'Ship the release notes');
  assert.deepEqual(parsed.tasks[0], {
    id: 'T1',
    title: 'Draft the notes',
    owner: 'writer',
    harness: 'claude',
    order: 1,
    doneWhen: 'the draft\nowner: reads it aloud',
    assumptions: ['the changelog is current', 'dates are UTC'],
  });
  assert.equal(parsed.tasks[1]?.reviews, 'T1');
});

test('replacing a rule with an existing one removes only the superseded line', () => {
  const content =
    '# TEAM\r\n## Decisions  \r\n- Keep   \r\n  this\r\n\r\n## Rules\r\n- Old\r\n- New\r\n## Routing';
  assert.equal(editTeamLine(content, 'rules', 'New', 'Old'), content.replace('- Old\r\n', ''));
  assert.equal(editTeamLine(content, 'rules', 'Other', 'Old'), content.replace('Old', 'Other'));
  assert.equal(
    editTeamLine(content, 'rules', 'Extra'),
    content.replace('## Routing', '- Extra\r\n## Routing'),
  );
});

test('routing reads wrapped preferences in both complete and draft teams', () => {
  const routes = `## Routing
- builder:
  opencode, devin
- reviews: codex,
  claude`;
  const expected = [
    { kind: 'builder', harnesses: ['opencode', 'devin'] },
    { kind: 'reviews', harnesses: ['codex', 'claude'] },
  ];
  assert.deepEqual(parseTeamRouting(routes), expected);
  assert.deepEqual(value(parseTeam(`# TEAM\n## Rules\n## Decisions\n${routes}`)).routing, expected);
});

const brief: Brief = {
  taskId: 'T2',
  title: 'Write the tests',
  fields: {
    goal: 'Ship the release notes',
    'your words': 'make it safe',
    task: 'Add tests\nfor the parser',
    'done when': 'npm test passes',
    context: 'none',
    'already decided': 'none',
    'may touch': 'src/notes/',
    'needs a yes': 'none',
    'when done': 'report to the lead',
  },
};

test('a brief written by DROIDEX reads back the same, with ports only when it has them', () => {
  assert.deepEqual(value(parseBrief(renderBrief(brief), 'T2')), brief);
  const withPorts = { ...brief, fields: { ...brief.fields, ports: '5180' } };
  assert.deepEqual(value(parseBrief(renderBrief(withPorts), 'T2')), withPorts);
});

test('reports accept prose and matching headings but reject conflicting headers', () => {
  for (const opening of ['', 'Done!\n', 'T1 done\n', 'T1: Done — ']) {
    const report = value(parseReport(`${opening}Tests pass.\nPR #12`, 'T1', 'done'));
    assert.equal(renderReport('T1', 'done', report), 'T1 done\nTests pass.\nPR #12');
  }
  for (const message of ['T2 done', '**T2 done**', '# T2 done', '`T2 done`'])
    assert.deepEqual(problems(parseReport(message, 'T1', 'done')), [
      'This report names T2, but your task is T1.',
    ]);
  for (const message of [
    'T1 blocked',
    'Blocked: missing credentials',
    'T1: blocked.',
    '**T1 blocked**',
    '__T1 blocked__',
    '## **Blocked**',
    '### Blocked ###',
    '**Blocked** — waiting on CI',
    '_Blocked_ – waiting on CI',
    '`Blocked` - waiting on CI',
    '**T1** **blocked**',
  ]) {
    assert.deepEqual(problems(parseReport(message, 'T1', 'done')), [
      'Your report says blocked but status is done. Make them match.',
    ]);
  }
  assert.deepEqual(value(parseReport('Stopped the server.', 'T1', 'done')).lines, [
    'Stopped the server.',
  ]);
  const prose = 'Done implementing the parser and tests pass.';
  assert.deepEqual(value(parseReport(prose, 'T1', 'done')).lines, [prose]);
  assert.deepEqual(problems(parseReport('Done: tests pass.', 'T1', 'blocked')), [
    'Your report says done but status is blocked. Make them match.',
  ]);
});

test('folding preserves final details and a separate question line', () => {
  const report = value(
    parseReport('T1 needs input\n1\n2\n3\n4\n5\n6\nneeds: Which branch?', 'T1', 'needs input'),
  );
  assert.equal(
    renderReport('T1', 'needs input', report),
    'T1 needs input\n1\n2\n3\n4 5 6\nneeds: Which branch?',
  );
});
