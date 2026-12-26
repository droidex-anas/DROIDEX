import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ProviderKind, SkillCatalog, SkillCommand } from '@droidex/protocol';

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
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  for (const name of ['CLAUDE', 'CODEX', 'DEVIN', 'DROID', 'OPENCODE'])
    process.env[`${name}_PATH`] = process.execPath;
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME'])
    Reflect.deleteProperty(process.env, name);
  t.after(() => {
    for (const name of Object.keys(process.env))
      if (!(name in before)) Reflect.deleteProperty(process.env, name);
    Object.assign(process.env, before);
    rmSync(root, { recursive: true, force: true });
  });
  return {
    home,
    repo,
    skill(folder: string, name: string, about: string) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${about}\n---\n`);
    },
    async ask(command: Omit<SkillCommand, 'requestId'>, cwd = repo): Promise<SkillCatalog> {
      let answer: SkillCatalog | undefined;
      await handleSkillCommand({ ...command, requestId: 'r', cwd } as SkillCommand, (event) => {
        if (event.type === 'mcp.catalog') answer = event.skills;
      });
      assert.ok(answer);
      return answer;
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

  const catalog = await ask(LIST);
  const deploy = find(catalog, 'deploy');
  assert.equal(deploy.differs, true);
  assert.deepEqual(
    Object.fromEntries(
      deploy.copies.map(({ places, usedBy }) => [places[0].path, [...usedBy].sort()]),
    ),
    {
      '~/.agents/skills/deploy': ['codex', 'devin'],
      '~/.claude/skills/deploy': ['claude', 'devin'],
      [join(repo, '.agents/skills/deploy')]: ['codex', 'devin', 'droid', 'opencode'],
    },
  );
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
  const catalog = await toggle('seed', false, ['codex', 'droid']);
  assert.deepEqual(
    find(catalog, 'ship')
      .loads.map(({ harness, enabled }) => [harness, enabled])
      .sort(),
    [
      ['claude', false],
      ['codex', false],
      ['devin', true],
      ['droid', false],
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
  assert.deepEqual(JSON.parse(readFileSync(droidOffSettings(repo) ?? '', 'utf8')), {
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

  // Devin cannot leave one out, so it is never told it did.
  await assert.rejects(toggle('ship', false, ['devin']), /changed/);
});

test('copying to the shared folder replaces nothing and takes nothing from outside the skill', async (t) => {
  const { home, repo, skill, ask } = workspace(t);
  const shared = join(home, '.agents/skills');
  const copy = (skillPath: string) => ask({ type: 'mcp.add', skillPath } as SkillCommand);
  skill(join(home, '.claude/skills/notes'), 'notes', 'Mine');
  mkdirSync(join(home, '.claude/skills/notes/bin'));
  writeFileSync(join(home, '.claude/skills/notes/bin/run'), 'run');
  symlinkSync('bin/run', join(home, '.claude/skills/notes/latest'));

  const catalog = await copy('~/.claude/skills/notes');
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
  await assert.rejects(copy('~'), /has moved/);
  assert.deepEqual(readdirSync(shared).sort(), ['notes', 'plan']);
  assert.equal(existsSync(join(home, '.agents/up')), false);
});
