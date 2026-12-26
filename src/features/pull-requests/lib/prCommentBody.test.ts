import assert from 'node:assert/strict';
import test from 'node:test';

import { prCommentBlocks } from './prCommentBody';

test('code samples and ordinary markdown pass through untouched', () => {
  const bodies = {
    'markup shown inside a fence': [
      'How the marker looks:',
      '',
      '~~~html',
      '<!-- cubic:review-summary:start -->',
      '<details>',
      '<summary>Not a real disclosure</summary>',
      '</details>',
      '~~~',
    ].join('\n'),
    'a longer fence closing only on a run at least as long': [
      '````md',
      '```ts',
      'const a = 1;',
      '```',
      '````',
    ].join('\n'),
    'blank lines inside a fence': ['```ts', 'const a = 1;', '', '', 'const b = 2;', '```'].join(
      '\n',
    ),
    'ordinary markdown': 'Please preserve **this decision**.\n\n- First\n- Second',
    'markup inside inline code spans':
      'Write `<details>` (or `` `<summary>` ``) to fold a section.',
    'indented code blocks': [
      'Example:',
      '',
      '    <details>',
      '    <summary>sample</summary>',
      '    </details>',
      '',
      'Done.',
    ].join('\n'),
    'a longer backtick run inside a shorter inline code span':
      '``code ``` <details><summary>still code</summary>payload</details> `` after',
  };
  for (const [name, body] of Object.entries(bodies)) {
    assert.deepEqual(prCommentBlocks(body), [{ kind: 'markdown', text: body }], name);
  }
});
