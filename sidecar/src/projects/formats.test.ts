import assert from 'node:assert/strict';
import test from 'node:test';

import {
  editTeamLine,
  parseBrief,
  parseHandoff,
  parsePlan,
  parseReport,
  parseTeam,
  parseTeamRouting,
  renderBrief,
  renderLead,
  renderReport,
  renderTeam,
  type Brief,
  type Parsed,
} from './formats.js';
import type { ProjectRecord } from './types.js';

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

test('a plan has two to six tasks', () => {
  assert.match(problems(parsePlan(plan(task('T1'))))[0] ?? '', /has 1 tasks; a plan has 2 to 6/);
  const seven = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'].map((id) => task(id));
  assert.match(problems(parsePlan(plan(...seven))).join('\n'), /has 7 tasks/);
  value(parsePlan(plan(...seven.slice(0, 6))));
});

test('a plan refusal names every missing field and how to write it', () => {
  const refused = problems(parsePlan(`# PLAN\n\n## T1: Bare\n\n## Two: Bad heading\n`));
  assert.deepEqual(refused, [
    'PLAN.md needs a "goal:" line with the goal in the user\'s words.',
    'T1 needs an "owner:" line naming its role, such as builder.',
    'T1 needs a "harness:" line naming one of droid, claude, codex, devin, opencode; it has "".',
    'T1 needs an "order:" line with a whole number from 1.',
    'T1 needs a "done when:" line with a check someone can run or see.',
    'T1 needs "assumptions:" with "- " lines, or the word none.',
    'PLAN.md, line 5: a task heading reads "## T1: <title>".',
  ]);
});

test('a review runs on another harness than the task it reviews', () => {
  assert.deepEqual(problems(parsePlan(plan(task('T1'), task('T2', 'droid', 'reviews: T1\n')))), [
    'T2 reviews T1 on the same harness (droid); a review runs on another harness.',
  ]);
  assert.deepEqual(problems(parsePlan(plan(task('T1'), task('T2', 'codex', 'reviews: T3\n')))), [
    'T2 reviews T3, which is not in the plan.',
  ]);
});

test('an unknown key in a plan is refused rather than read as text', () => {
  assert.match(
    problems(parsePlan(plan(task('T1', 'droid', 'priority: high\n'), task('T2')))).join('\n'),
    /T1, line \d+: unknown key "priority"/,
  );
});

test('a team written by DROIDEX reads back the same', () => {
  const team = {
    rules: ['Never push to main', 'Ask before\nspending money'],
    decisions: [],
    routing: [{ kind: 'reviews', harnesses: ['codex' as const, 'claude' as const] }],
  };
  assert.deepEqual(value(parseTeam(renderTeam(team))), team);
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

test('a team route names known harnesses, each once', () => {
  const team = (route: string) => `# TEAM\n## Rules\n## Decisions\n## Routing\n- ${route}\n`;
  assert.match(
    problems(parseTeam(team('reviews: codex, gemini')))[0] ?? '',
    /reviews: codex, gemini/,
  );
  assert.equal(problems(parseTeam(team('reviews: codex, codex'))).length, 1);
  assert.match(
    problems(parseTeam('# TEAM\n## Rules\n## Routing\n')).join('\n'),
    /needs a "## Decisions" section/,
  );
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

test("a brief is refused under another task's heading or with a field missing", () => {
  assert.match(
    problems(parseBrief(renderBrief(brief), 'T3'))[0] ?? '',
    /brief of T3; its heading names T2/,
  );
  const missing = renderBrief({ ...brief, fields: { ...brief.fields, context: '' } });
  assert.deepEqual(problems(parseBrief(missing, 'T2')), [
    'The brief of T2 needs a "context:" line; write none when there is nothing.',
  ]);
});

test('a handoff that needs input says what it needs', () => {
  const handoff = (status: string, more = '') =>
    `# T1 handoff\nstatus: ${status}\nupdated: 2026-12-12 10:00\n${more}`;
  assert.deepEqual(value(parseHandoff(handoff('done'), 'T1')), {
    status: 'done',
    updated: '2026-12-12 10:00',
  });
  assert.deepEqual(problems(parseHandoff(handoff('needs input'), 'T1')), [
    'A handoff that needs input says what in a "question:" line.',
  ]);
  assert.equal(
    value(parseHandoff(handoff('needs input', 'question: Which branch?\n'), 'T1')).question,
    'Which branch?',
  );
  assert.match(problems(parseHandoff(handoff('finished'), 'T1'))[0] ?? '', /one of working, done/);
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

test('LEAD.md shows the plan with each task state and what waits on the user', () => {
  const record: ProjectRecord = {
    id: '00000000-0000-4000-8000-000000000000',
    name: 'Release',
    goal: 'Ship the release notes',
    cwd: '/work',
    lead: { provider: 'droid' },
    tasks: [{ id: 'T1', state: 'done', workers: [] }],
    goalWakes: 0,
    wakes: [{ id: 'w1', kind: 'time', at: Date.UTC(2026, 11, 13, 9), note: 'check CI' }],
    inbox: [],
    waiting: [
      {
        id: 'q1',
        kind: 'question',
        taskId: 'T2',
        text: 'Which branch?',
        options: [],
        createdAt: 0,
      },
    ],
    createdAt: 0,
    updatedAt: 0,
  };
  const parsed = value(parsePlan(plan(task('T1'), task('T2', 'codex'))));
  assert.equal(
    renderLead(record, parsed),
    [
      '# LEAD: Release',
      'status: waiting on you',
      'your words: Ship the release notes',
      'plan: PLAN.md',
      'tasks:',
      '  T1 Task T1, droid, done, tasks/T1/HANDOFF.md',
      '  T2 Task T2, codex, planned, tasks/T2/HANDOFF.md',
      'waiting on you:',
      '  - T2: Which branch? (waiting_id q1)',
      'goal wakes: 0',
      'inbox: 0',
      'next wake: 2026-12-13T09:00:00.000Z (check CI)',
      'In anything a person reads, call a task by its title and a worker by its own title or its task’s title. Ids like T1 and W2 and role names belong only in tool arguments and file paths.',
      '',
    ].join('\n'),
  );
});
