import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  HARNESSES,
  type ProviderKind,
  type SkillCatalog,
  type SkillCommand,
} from '@droidex/protocol';

import { skillsOff } from '../providers/codex/appServer.js';
import { droidOffSettings } from '../providers/droid/droidOff.js';
import { openCodeEnvironment } from '../providers/opencode/opencodePermissionConfig.js';
import { handleSkillCommand } from './SkillSettings.js';
import { skillSwitches } from './skillSwitches.js';

/** A home folder with a repository in it, on a computer with every harness installed. */
function workspace(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'droidex-skills-')));
  const [home, repo] = [join(root, 'home'), join(root, 'repo')];
  mkdirSync(join(repo, '.git'), { recursive: true });
  const before = { ...process.env };
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    DROIDEX_USER_DATA_DIR: join(home, 'data'),
  });
  for (const { cli } of Object.values(HARNESSES)) process.env[cli.pathEnv] = process.execPath;
  const homes = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'GROK_HOME', 'XDG_CONFIG_HOME'];
  for (const name of homes) Reflect.deleteProperty(process.env, name);
  t.after(() => {
    for (const name of Object.keys(process.env))
      if (!(name in before)) Reflect.deleteProperty(process.env, name);
    Object.assign(process.env, before);
    rmSync(root, { recursive: true, force: true });
  });
  const ask = async (
    command: Omit<SkillCommand, 'requestId'>,
    cwd = repo,
  ): Promise<SkillCatalog> => {
    let answer: SkillCatalog | undefined;
    await handleSkillCommand({ ...command, requestId: 'r', cwd } as SkillCommand, (event) => {
      if (event.type === 'mcp.catalog') answer = event.skills;
    });
    assert.ok(answer);
    return answer;
  };
  return {
    home,
    repo,
    ask,
    /** Copies a skill as the page does, from the list it shows. */
    async copy(skillPath: string, listed?: SkillCatalog) {
      const { skills } = listed ?? (await ask(LIST));
      const copyId = skills
        .flatMap(({ copies }) => copies)
        .find(({ places }) => places.some(({ path }) => path === skillPath))?.id;
      return ask({ type: 'mcp.add', skillPath, copyId } as SkillCommand);
    },
    skill(folder: string, name: string, about: string) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${about}\n---\n`);
    },
  };
}

const LIST = { type: 'mcp.list', skills: true } as const;
const find = ({ skills }: SkillCatalog, name: string) => {
  const skill = skills.find((entry) => entry.name === name);
  assert.ok(skill, name);
  return skill;
};

test('copies of a skill are grouped by name, with the one each harness loads', async (t) => {
  const { home, repo, skill, ask } = workspace(t);
  skill(join(home, '.claude/skills/deploy'), 'deploy', 'Mine');
  skill(join(home, '.agents/skills/deploy'), 'deploy', 'Shared');
  skill(join(repo, '.agents/skills/deploy'), 'deploy', 'Repo');
  // A link is the same skill in a second place, not a second copy.
  skill(join(home, '.codex/skills/lint'), 'lint', 'Checks: style');
  symlinkSync(join(home, '.codex/skills/lint'), join(home, '.claude/skills/lint'));
  // Claude Code reads its own link to a shared skill, never the shared folder.
  skill(join(home, '.agents/skills/plan'), 'plan', 'Shared');
  symlinkSync(join(home, '.agents/skills/plan'), join(home, '.claude/skills/plan'));

  const catalog = await ask(LIST);
  const deploy = find(catalog, 'deploy');
  assert.equal(deploy.differs, true);
  assert.deepEqual(Object.fromEntries(deploy.loads.map(({ harness, from }) => [harness, from])), {
    claude: ['~/.claude/skills/deploy'],
    codex: [join(repo, '.agents/skills/deploy'), '~/.agents/skills/deploy'],
    devin: [
      join(repo, '.agents/skills/deploy'),
      '~/.agents/skills/deploy',
      '~/.claude/skills/deploy',
    ],
    antigravity: [join(repo, '.agents/skills/deploy')],
    copilot: [join(repo, '.agents/skills/deploy')],
    droid: [join(repo, '.agents/skills/deploy')],
    grok: [join(repo, '.agents/skills/deploy')],
    opencode: [join(repo, '.agents/skills/deploy')],
  });
  const plan = find(catalog, 'plan');
  assert.equal(plan.copies.length, 1);
  assert.deepEqual(plan.loads.find(({ harness }) => harness === 'claude')?.from, [
    '~/.claude/skills/plan',
  ]);
  const lint = find(catalog, 'lint');
  assert.equal(lint.description, 'Checks: style');
  assert.deepEqual(
    lint.copies.map(({ places }) => places.map(({ path, owner }) => [path, owner])),
    [
      [
        ['~/.claude/skills/lint', 'claude'],
        ['~/.codex/skills/lint', 'codex'],
      ],
    ],
  );
  assert.deepEqual(
    catalog.harnesses.filter(({ readsShared }) => !readsShared).map(({ harness }) => harness),
    ['claude'],
  );
});

test('a skill that is off is left out per chat, and only where its project is', async (t) => {
  const { home, repo, skill, ask } = workspace(t);
  // Claude Code goes by the folder, the others by the name.
  skill(join(home, '.claude/skills/ship-it'), 'ship', 'Mine');
  skill(join(home, '.agents/skills/ship'), 'ship', 'Shared');
  skill(join(repo, '.agents/skills/seed'), 'seed', 'Repo');
  const elsewhere = dirname(repo);
  const harnesses: ProviderKind[] = ['claude', 'codex', 'droid', 'opencode'];
  const toggle = (skillName: string, on: boolean, kinds: ProviderKind[]) =>
    ask({ type: 'mcp.toggle', skillName, harnesses: kinds, enabled: on } as SkillCommand);

  await toggle('ship', false, harnesses);
  // Copilot's own setting is the only one that turns a skill off there.
  mkdirSync(join(home, '.copilot'));
  writeFileSync(join(home, '.copilot/settings.json'), '{"disabledSkills":["ship"]}');
  const catalog = await toggle('seed', false, ['codex', 'droid']);
  assert.deepEqual(
    find(catalog, 'ship')
      .loads.map(({ harness, enabled }) => [harness, enabled])
      .sort(),
    [
      ['antigravity', true],
      ['claude', false],
      ['codex', false],
      ['copilot', false],
      ['devin', true],
      ['droid', false],
      ['grok', true],
      ['opencode', false],
    ],
  );
  assert.deepEqual(skillSwitches.offFor('claude', repo), ['ship-it']);
  assert.deepEqual(skillsOff(join(repo, 'src')), {
    'skills.config': [
      { name: 'ship', enabled: false },
      { name: 'seed', enabled: false },
    ],
  });
  assert.deepEqual(skillSwitches.offFor('codex', elsewhere), ['ship']);
  assert.deepEqual(JSON.parse(readFileSync(droidOffSettings(repo, []) ?? '', 'utf8')), {
    disabledSkills: ['seed', 'ship'],
  });
  const config = (version: string) =>
    JSON.parse(
      openCodeEnvironment({}, 'session', undefined, version, { cwd: repo }).OPENCODE_CONFIG_CONTENT,
    );
  assert.deepEqual(config('2.5.1').permissions.at(-1), {
    action: 'skill',
    resource: 'ship',
    effect: 'deny',
  });
  assert.deepEqual(config('1.14.0').permission.skill, { '*': 'ask', ship: 'deny' });

  // Claude Code has this one only in the project, whatever its link points at.
  skill(join(home, '.agents/skills/lint'), 'lint', 'Shared');
  mkdirSync(join(repo, '.claude/skills'), { recursive: true });
  symlinkSync(join(home, '.agents/skills/lint'), join(repo, '.claude/skills/lint'));
  await toggle('lint', false, ['claude']);
  assert.deepEqual(skillSwitches.offFor('claude', repo), ['ship-it', 'lint']);
  assert.deepEqual(skillSwitches.offFor('claude', elsewhere), ['ship-it']);

  // A switch that could not be saved takes no effect, then or with the next save.
  const store = join(home, 'data/skill-switches.json');
  rmSync(store);
  mkdirSync(join(store, 'in-the-way'), { recursive: true });
  await assert.rejects(toggle('lint', false, ['codex']));
  assert.deepEqual(skillSwitches.offFor('codex', elsewhere), ['ship']);
  rmSync(store, { recursive: true });
  await toggle('ship', true, harnesses);
  assert.deepEqual(skillSwitches.offFor('codex', elsewhere), []);

  // Devin cannot leave one out, so it is never told it did.
  await assert.rejects(toggle('ship', false, ['devin']), /changed/);
});

test('names a harness knows one skill by are switched off each in its own reach', async (t) => {
  const { home, repo, skill, ask } = workspace(t);
  const sibling = join(dirname(repo), 'sibling');
  skill(join(home, '.claude/skills/personal-lint'), 'lint', 'Mine');
  for (const project of [repo, sibling])
    skill(join(project, '.claude/skills/repo-lint'), 'lint', 'Repo');

  await ask({
    type: 'mcp.toggle',
    skillName: 'lint',
    harnesses: ['claude'],
    enabled: false,
  } as SkillCommand);
  assert.deepEqual(skillSwitches.offFor('claude', repo), ['personal-lint', 'repo-lint']);
  assert.deepEqual(skillSwitches.offFor('claude', sibling), ['personal-lint']);
});

test('copying to the shared folder replaces nothing and takes nothing from outside the skill', async (t) => {
  const { home, repo, skill, ask, copy } = workspace(t);
  const shared = join(home, '.agents/skills');
  skill(join(home, '.claude/skills/notes'), 'notes', 'Mine');
  mkdirSync(join(home, '.claude/skills/notes/bin'));
  writeFileSync(join(home, '.claude/skills/notes/bin/run'), 'run');
  symlinkSync('bin/run', join(home, '.claude/skills/notes/latest'));

  // A list asked for during the copy waits for it, so it is never out of date.
  const listed = await ask(LIST);
  const [, catalog] = await Promise.all([copy('~/.claude/skills/notes', listed), ask(LIST)]);
  assert.deepEqual(
    find(catalog, 'notes').copies.map(({ places }) => places[0].scope),
    ['shared', 'user'],
  );
  assert.equal(readFileSync(join(shared, 'notes/latest'), 'utf8'), 'run');

  // Another skill of that name, and a folder of that name that is no skill.
  skill(join(repo, '.claude/skills/notes'), 'notes', 'Other');
  await assert.rejects(copy(join(repo, '.claude/skills/notes')), /Nothing was copied/);
  assert.match(readFileSync(join(shared, 'notes/SKILL.md'), 'utf8'), /Mine/);
  mkdirSync(join(shared, 'plan'));
  skill(join(repo, '.claude/skills/plan'), 'plan', 'Repo');
  await assert.rejects(copy(join(repo, '.claude/skills/plan')), /Nothing was copied/);

  writeFileSync(join(home, 'secret'), 'secret');
  skill(join(repo, '.claude/skills/leak'), 'leak', 'Repo');
  symlinkSync(join(home, 'secret'), join(repo, '.claude/skills/leak/notes.md'));
  await assert.rejects(copy(join(repo, '.claude/skills/leak')), /outside its folder/);
  skill(join(repo, '.claude/skills/up'), '../../up', 'Repo');
  await assert.rejects(copy(join(repo, '.claude/skills/up')), /cannot be a folder/);
  await assert.rejects(copy('~'), /changed after it was listed/);
  assert.deepEqual(readdirSync(shared).sort(), ['notes', 'plan']);
  assert.equal(existsSync(join(home, '.agents/up')), false);
});

test('a copy is given up when its source or its place changes under it', async (t) => {
  const { home, skill, ask, copy } = workspace(t);
  const [shared, mine] = [join(home, '.agents/skills'), join(home, '.claude/skills')];
  const { cp } = fsPromises;
  let meanwhile = () => {};
  t.mock.method(fsPromises, 'cp', async (...args: Parameters<typeof cp>) => {
    meanwhile();
    await cp(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  skill(join(mine, 'notes'), 'notes', 'Mine');
  skill(join(home, 'other'), 'notes', 'Not a skill');
  meanwhile = () => {
    renameSync(join(mine, 'notes'), join(home, 'moved'));
    symlinkSync(join(home, 'other'), join(mine, 'notes'));
  };
  await assert.rejects(copy('~/.claude/skills/notes'), /changed after it was listed/);
  assert.deepEqual(readdirSync(shared), []);

  // Replaced before the click rather than during the copy.
  meanwhile = () => {};
  skill(join(mine, 'plan'), 'plan', 'Mine');
  const listed = await ask(LIST);
  rmSync(join(mine, 'plan'), { recursive: true });
  skill(join(mine, 'plan'), 'plan', 'Mine');
  await assert.rejects(copy('~/.claude/skills/plan', listed), /changed after it was listed/);
  assert.deepEqual(readdirSync(shared), []);

  // Even an empty folder is someone's.
  meanwhile = () => {
    mkdirSync(join(shared, 'plan'));
  };
  await assert.rejects(copy('~/.claude/skills/plan'), /Nothing was copied/);
  assert.deepEqual(readdirSync(shared), ['plan']);
  assert.deepEqual(readdirSync(join(shared, 'plan')), []);

  // A link in place of the shared folder would put the copy somewhere else.
  meanwhile = () => {};
  rmSync(shared, { recursive: true });
  symlinkSync(join(home, 'other'), shared);
  await assert.rejects(copy('~/.claude/skills/plan'), /not a folder of its own/);
  assert.deepEqual(readdirSync(join(home, 'other')), ['SKILL.md']);
});
