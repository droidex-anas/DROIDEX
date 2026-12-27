import assert from 'node:assert/strict';
import test from 'node:test';

import { APP_TOOLS, connectorTag, promptTextWithTools } from './appTools';
import { composePrompt, promptDisplayParts, runsAsCompactCommand } from './composePrompt';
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
  // A paste that happens to mention a skill does not take the staged one's place.
  const pasted = withPastedTexts('', [{ text: 'see `/review` for this' }]);
  assert.match(composePrompt(pasted, ['review'], []), /^\/review /);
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

test('a tagged connector names its server to the agent and comes back as its tag', () => {
  const notion = connectorTag({ name: 'droidex-notion', label: 'Notion', host: 'mcp.notion.com' });
  const wiki = connectorTag({ name: 'droidex-my-team-wiki', label: 'Team "wiki" (v2)' });
  const figma = connectorTag({ name: 'figma', host: 'mcp.figma.com' });
  const library = APP_TOOLS.filter((tool) => tool.name === 'Library');
  const sent = promptTextWithTools('find the plan', [notion, wiki, figma, ...library]);
  assert.match(sent, /Use the connected Notion tools \(droidex-notion\) for this\. /);
  const { text, tools } = promptDisplayParts(sent);
  assert.equal(text, 'find the plan');
  assert.deepEqual(tools, [...library, notion, wiki, figma]);
});

test('tagged DROIDEX tools travel as words after a command', () => {
  const tagged = APP_TOOLS.filter((tool) => ['Computer', 'Library'].includes(tool.name));
  const sent = promptTextWithTools('/review check the app', tagged);
  assert.match(sent, /^\/review Use the DROIDEX Computer tools \(droidex-computer\) for this\. /);
});
