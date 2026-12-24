import assert from 'node:assert/strict';
import test from 'node:test';

import { APP_TOOLS, promptTextWithTools } from './appTools';
import {
  canNameSkillAfter,
  withoutInlineSkill,
  composePrompt,
  isVisualizeCommand,
  parseSlashSkillInvocation,
  promptDisplayParts,
  promptDisplayText,
  promptTextWithVisualize,
  responseFormatForPrompt,
  runsAsCompactCommand,
} from './composePrompt';
import { withPastedTexts } from './pastedText';

test('composePrompt uses a slash invocation for one skill, an explicit instruction for several, and leaves /visualize alone', () => {
  assert.equal(composePrompt('PR #100', ['review'], []), '/review PR #100');
  assert.equal(composePrompt('', ['review'], []), '/review');
  assert.equal(composePrompt('PR #100', ['review'], ['src/a.ts']), '/review PR #100\n\n@src/a.ts');
  assert.equal(
    composePrompt('inspect this', ['review', 'semgrep'], []),
    'Use these skills: "review", "semgrep".\n\ninspect this',
  );
  assert.equal(
    composePrompt('/visualize compare renderer timings', [], []),
    '/visualize compare renderer timings',
  );
  assert.equal(composePrompt('/visualize', [], []), '/visualize');
});

test('a typed slash invocation separates the exact catalog skill from its prompt', () => {
  const skills = [{ name: 'review' }, { name: 'semgrep' }];
  assert.deepEqual(parseSlashSkillInvocation('/review PR #100', skills), {
    skillName: 'review',
    prompt: 'PR #100',
  });
  assert.deepEqual(parseSlashSkillInvocation('/SEMGREP what is this for?', skills), {
    skillName: 'semgrep',
    prompt: 'what is this for?',
  });
  assert.equal(parseSlashSkillInvocation('/unknown leave this alone', skills), undefined);
});

test('a prompt with no free text displays its Visualize and skill labels, peeling a multi-skill wrapper', () => {
  const composed = composePrompt('', ['review', 'semgrep'], []);
  assert.equal(composed, 'Use these skills: "review", "semgrep".');
  assert.deepEqual(promptDisplayParts(composed), {
    text: '',
    skills: ['review', 'semgrep'],
    visualize: false,
    tools: [],
  });
  assert.deepEqual(promptDisplayParts(composed, ['review', 'semgrep']), {
    text: '',
    skills: ['review', 'semgrep'],
    visualize: false,
    tools: [],
  });
  assert.equal(promptDisplayText(composed), 'review, semgrep');

  assert.equal(promptDisplayText('/visualize', []), 'Visualize');
  assert.equal(promptDisplayText('/visualize', ['review']), 'Visualize, review');
  assert.equal(promptDisplayText('/review', ['review']), 'review');
  const ordinary = 'Use these skills: documentation.';
  assert.equal(promptDisplayText(ordinary), ordinary);
});

test('promptDisplayParts peels Visualize and slash skills off composed text', () => {
  for (const example of [
    {
      text: '/visualize a histogram',
      want: { text: 'a histogram', skills: [], visualize: true, tools: [] },
    },
    {
      text: '/visualize',
      want: { text: '', skills: [], visualize: true, tools: [] },
    },
    {
      text: '/review PR #100',
      want: { text: 'PR #100', skills: ['review'], visualize: false, tools: [] },
    },
    {
      text: '/review /visualize PR #100',
      skills: ['review'],
      want: { text: 'PR #100', skills: ['review'], visualize: true, tools: [] },
    },
    {
      text: 'Use these skills: "review", "semgrep".\n\ninspect this',
      skills: ['review', 'semgrep'],
      want: { text: 'inspect this', skills: ['review', 'semgrep'], visualize: false, tools: [] },
    },
    {
      text: 'Use these skills: "review", "semgrep".\n\ninspect this',
      want: { text: 'inspect this', skills: ['review', 'semgrep'], visualize: false, tools: [] },
    },
    {
      text: '/compact the session',
      want: { text: '/compact the session', skills: [], visualize: false, tools: [] },
    },
    {
      text: '/settings',
      want: { text: '/settings', skills: [], visualize: false, tools: [] },
    },
    {
      text: 'Use these skills: documentation.',
      want: { text: 'Use these skills: documentation.', skills: [], visualize: false, tools: [] },
    },
  ]) {
    assert.deepEqual(promptDisplayParts(example.text, example.skills), example.want);
  }
});

test('the Visualize chip sends what typing the command sends, and an existing App keeps follow-ups App-capable', () => {
  assert.equal(
    promptTextWithVisualize('compare renderer timings', true),
    '/visualize compare renderer timings',
  );
  assert.equal(promptTextWithVisualize('', true), '/visualize');
  // Already typed: the chip must not double the command.
  assert.equal(promptTextWithVisualize('/visualize a histogram', true), '/visualize a histogram');
  assert.equal(promptTextWithVisualize('leave this alone', false), 'leave this alone');
  // /visualize stays an app command even when a provider skill has the same name.
  assert.equal(isVisualizeCommand('/visualize chart these results'), true);
  assert.equal(isVisualizeCommand('/visualizer is a different prompt'), false);

  assert.equal(responseFormatForPrompt('make the points larger', true), 'app-followup');
  assert.equal(responseFormatForPrompt('ordinary question', false), undefined);
  assert.equal(responseFormatForPrompt('/visualize a histogram', false), 'app-create');
});

test('only catalog harness commands suppress App follow-up formatting', () => {
  const commands = [
    { name: 'team/review' },
    { name: 'compact' },
    { name: 'review', aliases: ['inspect'] },
  ];

  assert.equal(responseFormatForPrompt('/compact', true, commands), undefined);
  assert.equal(responseFormatForPrompt('  /compact', true, commands), undefined);
  assert.equal(responseFormatForPrompt('/team/review src', true, commands), undefined);
  assert.equal(responseFormatForPrompt('/review uncommitted', true, commands), undefined);
  assert.equal(responseFormatForPrompt('/inspect uncommitted', true, commands), undefined);

  assert.equal(
    responseFormatForPrompt('/tmp/notes.md summarise this', true, commands),
    'app-followup',
  );
  assert.equal(responseFormatForPrompt('/tmp', true, commands), 'app-followup');
  assert.equal(responseFormatForPrompt('/Users/x', true, commands), 'app-followup');
  assert.equal(responseFormatForPrompt('//y', true, commands), 'app-followup');

  assert.equal(responseFormatForPrompt('/', true, commands), 'app-followup');
  assert.equal(responseFormatForPrompt('/visualize compare timings', true, commands), 'app-create');
});

const nothingStaged = { visualizeSelected: false, skillCount: 0, fileCount: 0 };

// Skills and files already made the same words a prompt. Visualize did not, so
// staging it and typing /compact compacted the session and dropped the plugin.
test('a bare compact alias runs as a command only when nothing is staged', () => {
  for (const alias of ['/compact', '/compaction', '/compression']) {
    assert.equal(runsAsCompactCommand(alias, nothingStaged), true);
  }
  assert.equal(runsAsCompactCommand('/compact this thread please', nothingStaged), false);
  assert.equal(runsAsCompactCommand('what does /compact do?', nothingStaged), false);
  assert.equal(
    runsAsCompactCommand('/compact', { ...nothingStaged, visualizeSelected: true }),
    false,
  );
  assert.equal(runsAsCompactCommand('/compact', { ...nothingStaged, skillCount: 1 }), false);
});

test('a skill named mid-sentence is sent and shown once, where it was written', () => {
  const sent = composePrompt('how `/frontend-design` are you?', ['frontend-design'], []);
  assert.equal(sent, 'how `/frontend-design` are you?');
  // Only a skill the words do not place leads the prompt.
  assert.equal(composePrompt('how `/a` are you?', ['a', 'b'], []), '/b how `/a` are you?');
  assert.equal(responseFormatForPrompt('compare these, `/visualize` them', false), 'app-create');
  assert.deepEqual(promptDisplayParts(sent, ['frontend-design']), {
    text: 'how `/frontend-design` are you?',
    skills: [],
    visualize: false,
    tools: [],
  });
});

test('words that open with a slash are a skill only when one has that name', () => {
  const skillsIn = (text: string, known?: ReadonlySet<string>) =>
    promptDisplayParts(text, undefined, known).skills;
  assert.deepEqual(skillsIn('/Users/me/notes.md look at this'), []);
  assert.deepEqual(skillsIn('/tmp is full', new Set(['review'])), []);
  assert.deepEqual(skillsIn('/review the diff', new Set(['review'])), ['review']);
  // Until the catalog lands, history falls back to the shape of a command.
  assert.deepEqual(skillsIn('/review the diff'), ['review']);
});

test('a skill has no place inside a code block, and taking one out leaves the block alone', () => {
  assert.equal(canNameSkillAfter('fix this: '), true);
  assert.equal(canNameSkillAfter('fix this:\n```\nconst a = 1;\n'), false);
  assert.equal(
    withoutInlineSkill('chart `/visualize` it\n```\n`/visualize`\n```', 'visualize'),
    'chart it\n```\n`/visualize`\n```',
  );
  // A paste that happens to mention a skill does not take the staged one's place.
  const pasted = withPastedTexts('', ['see `/review` for this']);
  assert.match(composePrompt(pasted, ['review'], []), /^\/review /);
});

test('tagged DROIDEX tools travel as words after a command and come back as tags', () => {
  const tagged = APP_TOOLS.filter((tool) => ['Computer', 'Library'].includes(tool.name));
  const sent = promptTextWithTools('/review check the app', tagged);
  assert.match(sent, /^\/review Use the DROIDEX Computer tools \(droidex-computer\) for this\. /);
  assert.deepEqual(promptDisplayParts(sent), {
    text: 'check the app',
    skills: ['review'],
    visualize: false,
    tools: tagged,
  });
  assert.equal(promptDisplayText(promptTextWithTools('', tagged)), 'Computer, Library');
});
