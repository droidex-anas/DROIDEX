import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TranscriptEvent } from '@droidex/protocol';
import { SkillCard } from './skillCard';

const SKILL_EVENT: TranscriptEvent = {
  id: 'e1',
  appSessionId: 's',
  sourceSessionId: 's',
  role: 'primary',
  ts: 0,
  kind: 'tool_call',
  toolName: 'Skill',
  toolArgs: { skill: 'review', args: 'src/auth' },
};

test('a skill answer reads as a named invocation with its result, never raw JSON arguments', () => {
  const html = renderToStaticMarkup(
    createElement(SkillCard, { event: SKILL_EVENT, output: 'Reviewed src/auth.', forceOpen: true }),
  );
  assert.match(html, /data-icon="skill"/);
  assert.match(html, /text-skill[^>]*>review</);
  assert.match(html, />src\/auth</);
  assert.match(html, /Reviewed src\/auth\./);
  // Raw JSON in rendered text is escaped, so the icon's own data-icon="skill" does not count.
  assert.ok(!html.includes('&quot;skill&quot;'));
});
