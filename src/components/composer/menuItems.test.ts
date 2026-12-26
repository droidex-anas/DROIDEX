import assert from 'node:assert/strict';
import test from 'node:test';
import { chipNamedBy, composerMenu, composerTrigger, type MenuEntry } from './menuItems';
import { VISUALIZE_COMMAND } from '../../lib/composePrompt';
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
    appTools: [],
    connectors: [],
    files,
    frames,
    components,
  });
};

const rowsFor = (...args: Parameters<typeof menuFor>) =>
  painted(menuFor(...args).entries).filter((label) => !label.endsWith(':'));

const frame = (designId: string, name: string): CanvasFrame => ({
  designId,
  name,
  rect: { x: 0, y: 0, width: 1440, height: 900 },
  layoutVersion: 1,
  manifestVersion: 1,
  revisionId: 'r1',
  designSystem: { id: 'droidex', version: 2, mode: 'dark' },
  variantOf: null,
  seededRevisionId: null,
  hidden: false,
  build: { status: 'pending', generation: 1 },
});

test('a slash token opens the menu on what follows it', () => {
  assert.deepEqual(composerTrigger('/rev', 4), {
    kind: 'slash',
    query: 'rev',
    start: 0,
    end: 4,
  });
  assert.deepEqual(composerTrigger('fix the bug @src/ma', 19), {
    kind: 'file',
    query: 'src/ma',
    start: 12,
    end: 19,
  });
  // Only the token the caret is inside opens a menu.
  assert.equal(composerTrigger('/review the diff', 16), null);
  assert.equal(composerTrigger('an email@example.com', 20), null);
  // A path is the writer's own words.
  assert.equal(composerTrigger('look at /Users/me', 17), null);
});

test('the section holding the better match leads, and each section stays ranked', () => {
  const catalog = [
    row('roast', { description: 'Review code and roast it' }),
    row('review', { description: 'Review code changes' }),
  ];
  // Prefixed by both kinds, commands keep the lead they have always had, and
  // the skill named for the query leads the ones that only mention it.
  assert.deepEqual(rowsFor('/rev', catalog), ['/review', 'review', 'roast']);
  // Commands match on their name alone, so a description mentioning the query
  // does not put a command in the list.
  assert.deepEqual(rowsFor('/comp', catalog), ['/compact']);
});

test('a fully typed name narrows the menu to it, and a space stages a named skill', () => {
  const catalog = [
    row('roast', { description: 'Review code and roast it' }),
    row('mod', { description: 'Modify a file' }),
  ];
  assert.deepEqual(rowsFor('/mod', catalog), ['mod']);
  assert.deepEqual(rowsFor('/Model', catalog), ['/model']);

  const chipFor = (text: string, extra: SlashCommand[] = []) => {
    const trigger = composerTrigger(text, text.length);
    assert.ok(trigger);
    const menu = composerMenu(trigger, {
      commands: { provider: 'droid', commands: [...commands, ...extra] },
      catalog,
      appTools: [],
      connectors: [],
      files: [],
      frames: [],
      components: [],
    });
    return chipNamedBy(trigger, menu);
  };
  assert.deepEqual(chipFor('/mod'), { type: 'catalog', item: catalog[1] });
  const visualize = command(VISUALIZE_COMMAND.cmd);
  assert.deepEqual(chipFor('/visualize', [visualize]), { type: 'command', command: visualize });
  // Other commands keep the space as text, and a partial name is not a choice yet.
  assert.equal(chipFor('/model'), null);
  assert.equal(chipFor('/roa'), null);
  // Mid-sentence the same word may be a page or a folder, so it has to be picked.
  assert.equal(chipFor('open /mod'), null);
});

test("a harness's commands read apart from the app's own, and skills read by scope", () => {
  const catalog = [
    row('security-review', { kind: 'command', provider: 'claude', scope: 'system' }),
    row('deploy', { provider: 'claude', scope: 'repo' }),
    row('notes', { provider: 'claude', scope: 'user' }),
    row('atomic-agents:create', { provider: 'claude', scope: 'atomic-agents' }),
    row('atomic-agents', {
      provider: 'claude',
      kind: 'plugin',
      scope: 'system',
      displayName: 'Atomic Agents',
      filePath: 'plugin://atomic-agents',
    }),
  ];
  assert.deepEqual(painted(menuFor('/', catalog, [], [], [], 'claude').entries), [
    'Claude commands:',
    'security-review',
    'App commands:',
    '/compact',
    '/model',
    '/review',
    'Skills:',
    'deploy',
    'notes',
    'Atomic Agents:',
    'atomic-agents:create',
  ]);
});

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

test('a row the harness will not let a prompt invoke is not offered', () => {
  const catalog = [
    row('hidden', { userInvocable: false }),
    row('off', { enabled: false }),
    row('usable'),
  ];
  assert.deepEqual(rowsFor('/', catalog), ['/compact', '/model', '/review', 'usable']);
});

test('mentions list files, then the apps and plugins the harness published', () => {
  const catalog = [
    row('linear', { kind: 'app', displayName: 'Linear', filePath: 'app://linear' }),
    row('greptile', { kind: 'plugin', filePath: 'plugin://greptile' }),
  ];
  assert.deepEqual(painted(menuFor('@', catalog, ['src/main.ts']).entries), [
    'Files:',
    'src/main.ts',
    'Apps:',
    'linear',
    'Plugins:',
    'greptile',
  ]);
  // An app named exactly for the query leads the files that merely contain it.
  assert.deepEqual(rowsFor('@linear', catalog, ['src/linear-notes.ts']), [
    'linear',
    'src/linear-notes.ts',
  ]);
});

test("in a chat on a canvas, mentions lead with the canvas's frames, matched by name", () => {
  const frames = [frame('d1', 'Pricing'), frame('d2', 'Hero')];
  assert.deepEqual(painted(menuFor('@', [], ['src/roadmap.md'], frames).entries), [
    'Frames:',
    'Pricing',
    'Hero',
    'Files:',
    'src/roadmap.md',
  ]);
  // A query puts the better match first: a file named for it leads a frame that only contains it.
  assert.deepEqual(rowsFor('@ro', [], ['src/roadmap.md'], frames), ['src/roadmap.md', 'Hero']);
  assert.deepEqual(rowsFor('@pri', [], [], frames), ['Pricing']);
});

test("the kit's components follow the frames, matched by name", () => {
  const entry = (name: string): CatalogListing => ({ name, module: null, note: null, props: [] });
  const components = [entry('Button'), entry('Pricing card'), entry('Badge')];
  assert.deepEqual(
    painted(menuFor('@', [], ['src/a.ts'], [frame('d1', 'Hero')], components).entries),
    ['Frames:', 'Hero', 'Components:', 'Button', 'Pricing card', 'Badge', 'Files:', 'src/a.ts'],
  );
  assert.deepEqual(rowsFor('@card', [], [], [frame('d1', 'Hero')], components), ['Pricing card']);
  // A kit with no catalog, or one still loading, offers no section.
  assert.deepEqual(painted(menuFor('@', [], [], [frame('d1', 'Hero')], []).entries), [
    'Frames:',
    'Hero',
  ]);
});

test('a query that matches nothing offers no rows, which closes the menu', () => {
  assert.deepEqual(rowsFor('/zzz', [row('review')]), []);
});

test('file rows lead with a matching name and stay within the row cap', () => {
  const files = ['src/lib/other/main.ts', 'src/main.ts', 'docs/mainframe.md'];
  assert.deepEqual(rowsFor('@main', [], files), [
    'src/main.ts',
    'docs/mainframe.md',
    'src/lib/other/main.ts',
  ]);
  const many = Array.from({ length: 80 }, (_, i) => `src/file${String(i)}.ts`);
  assert.equal(rowsFor('@file', [], many).length, 50);
});

test('catalog rows stay within the row cap', () => {
  const many = Array.from({ length: 60 }, (_, i) => row(`skill-${String(i)}`));
  const rows = rowsFor('/skill-', many);
  assert.equal(rows.filter((label) => label.startsWith('skill-')).length, 40);
});

test("a command that supersedes the harness's own hides that catalog row", () => {
  const harnessFast = row('fast', { kind: 'command', provider: 'claude', scope: 'system' });
  const trigger = composerTrigger('/fast', 5);
  assert.ok(trigger);
  const menu = composerMenu(trigger, {
    commands: {
      provider: 'claude',
      commands: [{ ...command('/fast'), supersedesHarnessCommand: true }],
    },
    catalog: [harnessFast],
    appTools: [],
    connectors: [],
    files: [],
    frames: [],
    components: [],
  });

  assert.deepEqual(
    painted(menu.entries).filter((label) => !label.endsWith(':')),
    ['/fast'],
  );
});

test("a user command sharing an app command's name stays offered", () => {
  const catalog = [
    row('model', {
      kind: 'command',
      location: 'builtin',
      scope: 'system',
      filePath: '/commands/system/model.md',
    }),
    row('model', { kind: 'command', scope: 'user', filePath: '/commands/user/model.md' }),
    row('settings', {
      kind: 'command',
      location: 'builtin',
      scope: 'system',
      filePath: '/commands/system/settings.md',
    }),
    row('settings', { kind: 'command', scope: 'user', filePath: '/commands/user/settings.md' }),
  ];
  const trigger = composerTrigger('/', 1);
  assert.ok(trigger);
  const menu = composerMenu(trigger, {
    commands: {
      provider: 'droid',
      commands: [
        { ...command('/model'), supersedesHarnessCommand: true },
        { ...command('/settings'), supersedesHarnessCommand: true },
      ],
    },
    catalog,
    appTools: [],
    connectors: [],
    files: [],
    frames: [],
    components: [],
  });

  assert.deepEqual(
    menu.rows.map((menuRow) =>
      menuRow.type === 'catalog'
        ? `${menuRow.item.name}:${menuRow.item.scope ?? ''}`
        : menuRow.command.cmd,
    ),
    ['model:user', 'settings:user', '/model', '/settings'],
  );
});
