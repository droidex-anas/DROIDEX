import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SkillEntry } from '@droidex/protocol';

import { SkillsPage } from './SkillsSettings.js';

const base = { description: '', differs: false };
const shared: SkillEntry = {
  ...base,
  name: 'ship',
  differs: true,
  copies: [
    { id: 'shared', places: [{ path: '~/.agents/skills/ship', scope: 'shared' }] },
    { id: 'own', places: [{ path: '~/.claude/skills/ship', scope: 'user', owner: 'claude' }] },
  ],
  loads: [
    { harness: 'droid', from: ['~/.agents/skills/ship'], enabled: false },
    {
      harness: 'devin',
      from: ['~/.agents/skills/ship'],
      enabled: true,
      fixed: 'Devin has no setting for it.',
    },
  ],
};
const own: SkillEntry = {
  ...base,
  name: 'notes',
  copies: [
    {
      id: 'notes',
      places: [{ path: '~/.claude/skills/notes', scope: 'user', owner: 'claude' }],
    },
  ],
  loads: [{ harness: 'claude', from: ['~/.claude/skills/notes'], enabled: true }],
};
const onlyDevin: SkillEntry = { ...shared, name: 'plan', loads: shared.loads.slice(1) };

function render(skills: SkillEntry[]): string {
  return renderToStaticMarkup(
    createElement(SkillsPage, {
      catalog: {
        skills,
        harnesses: [
          { harness: 'droid', readsShared: true },
          { harness: 'claude', readsShared: false },
          { harness: 'devin', readsShared: true },
        ],
      },
      isLoading: false,
      refresh: () => undefined,
      onSwitch: () => undefined,
      onShare: () => undefined,
    }),
  );
}

test('a skill is listed once, with its copies, what is off and who cannot read it', () => {
  const html = render([own, shared]);
  assert.equal(html.match(/>ship</g)?.length, 1);
  assert.match(html, /2 different copies · Off in Droid/);
  assert.match(html, /which Claude Code does not read/);
  // Only the one that is not shared yet can be copied.
  assert.equal(html.match(/>Copy to shared</g)?.length, 1);
});

test('the switch covers only the harnesses that can leave the skill out', () => {
  assert.match(render([shared]), /aria-label="ship in Droid" aria-checked="false"/);
  const locked = render([onlyDevin]);
  assert.match(locked, /Devin has no setting for it/);
  assert.doesNotMatch(locked, /role="switch"/);
});
