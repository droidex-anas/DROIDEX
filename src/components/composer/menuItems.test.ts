import assert from 'node:assert/strict';
import test from 'node:test';
import { composerMenu, composerTrigger, type MenuEntry } from './menuItems';
import type { SlashCommand } from '../ComposerMenu';
import type { CanvasFrame, CatalogListing, ProviderKind, SkillInfo } from '@droidex/protocol';

const command = (cmd: string): SlashCommand => ({
  cmd,
  desc: '',
  icon: () => null,
  run: () => undefined,
});

const commands = [command('/compact'), command('/model'), command('/review')];

const row = (
  name: string,
  overrides: Partial<SkillInfo> & { provider?: ProviderKind } = {},
): SkillInfo => ({
  provider: 'droid',
  kind: 'skill',
  name,
  description: '',
  execution: 'harness',
  location: 'personal',
  filePath: `/skills/${name}/SKILL.md`,
  ...overrides,
});

// Labels read as "Section:" so a section's presence and order are part of the
// assertion; rows read as their own name.
const painted = (entries: MenuEntry[]) =>
  entries.map((entry) => {
    if (entry.kind !== 'row') return `${entry.text}:`;
    switch (entry.item.type) {
      case 'command':
        return entry.item.command.cmd;
      case 'catalog':
        return entry.item.item.name;
      case 'file':
        return entry.item.path;
      case 'frame':
        return entry.item.frame.name;
      case 'component':
        return entry.item.entry.name;
    }
  });

const menuFor = (
  text: string,
  catalog: SkillInfo[] = [],
  files: string[] = [],
  frames: CanvasFrame[] = [],
  components: CatalogListing[] = [],
  provider: ProviderKind = 'droid',
) => {
  const trigger = composerTrigger(text, text.length);
  assert.ok(trigger, `expected a trigger in ${JSON.stringify(text)}`);
  return composerMenu(trigger, {
    commands: { provider, commands },
    catalog,
    teammates: [],
    offers: [],
    appTools: [],
    connectors: [],
    files,
    frames,
    components,
  });
};

test('rows left over from another harness never paint in the selected harness menu', () => {
  const catalog = [
    row('security-review', { kind: 'command', provider: 'claude', scope: 'system' }),
    row('review-diff', { provider: 'claude', scope: 'repo' }),
    row('exec-plan', { kind: 'command', provider: 'codex', scope: 'system' }),
    row('implementation-notes', { provider: 'codex', scope: 'repo' }),
  ];

  assert.deepEqual(painted(menuFor('/', catalog, [], [], [], 'codex').entries), [
    'Codex commands:',
    'exec-plan',
    'App commands:',
    '/compact',
    '/model',
    '/review',
    'Skills:',
    'implementation-notes',
  ]);
});
