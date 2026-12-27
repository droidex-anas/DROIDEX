import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  PROVIDER_KINDS,
  type ProviderKind,
  type SkillCatalog,
  type SkillEntry,
  type SkillPlace,
} from '@droidex/protocol';
import { parse } from 'yaml';

import { homeRelative } from '../providers/mcpListing.js';
import { skillHarnesses } from '../providers/skillHarnesses.js';
import { sharedSkillsFolder, skillProjects, type SkillFolder } from '../providers/skillListing.js';
import { objectValue } from '../values.js';
import { skillSwitches, type SwitchedOffSkill } from './skillSwitches.js';

/** A folder with a SKILL.md, under one of the folders harnesses read. */
interface SkillOnDisk {
  path: string;
  /** Where it really is: the same for every link to one skill. */
  realPath: string;
  /** The folder itself, which another one put in its place does not have. */
  identity: string;
  name: string;
  description: string;
  hash: string;
  isNested: boolean;
}

interface FoundCopy {
  skill: SkillOnDisk;
  places: Map<string, SkillPlace>;
}

/** Where a harness finds a skill it uses, and what it calls it there. */
interface FoundLoad {
  skill: SkillOnDisk;
  name: string;
  project?: string;
}

/** Every copy of the skills with one name. */
export interface FoundSkill {
  name: string;
  copies: FoundCopy[];
  loads: Map<ProviderKind, FoundLoad[]>;
}

export interface FoundSkills {
  skills: FoundSkill[];
  catalog: SkillCatalog;
}

const MAX_DEPTH = 3;
// Harnesses match switches as patterns, and a copy's folder takes this name.
const PLAIN_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.: -]*$/u;

/** Reads the skills a chat in this folder can load, in every installed harness. */
export async function readSkills(cwd: string | undefined): Promise<FoundSkills> {
  const harnesses = await skillHarnesses();
  const projects = cwd ? skillProjects(cwd) : [];
  const shared = sharedSkillsFolder();
  const reads = new Map<string, Promise<SkillOnDisk[]>>();
  const read = (path: string) => {
    const reading = reads.get(path) ?? skillsUnder(path);
    reads.set(path, reading);
    return reading;
  };
  const byName = new Map<string, FoundSkill>();
  const add = (skill: SkillOnDisk, folder: SkillFolder, harness?: ProviderKind) => {
    let found = byName.get(skill.name);
    if (!found) byName.set(skill.name, (found = newSkill(skill.name)));
    let copy = found.copies.find((other) => other.skill.realPath === skill.realPath);
    if (!copy) found.copies.push((copy = { skill, places: new Map() }));
    const known = copy.places.get(skill.path);
    const owner = known?.owner ?? (folder.own ? harness : undefined);
    const ownScope = folder.project ? 'project' : 'user';
    copy.places.set(skill.path, {
      path: homeRelative(skill.path),
      scope: folder.path === shared ? 'shared' : ownScope,
      ...(owner ? { owner } : {}),
    });
    return found;
  };

  for (const skill of await read(shared)) add(skill, { path: shared });
  const installed: SkillCatalog['harnesses'] = [];
  for (const kind of PROVIDER_KINDS) {
    const harness = harnesses[kind];
    if (!harness.isInstalled()) continue;
    const groups = harness.folders(projects);
    installed.push({
      harness: kind,
      readsShared: groups.some((group) => group.some(({ path }) => path === shared)),
    });
    for (const group of groups) {
      const loaded = new Set<string>();
      for (const folder of group)
        for (const skill of await read(folder.path)) {
          if (skill.isNested && !harness.readsNested) continue;
          const found = add(skill, folder, kind);
          const name = harness.namedByFolder ? basename(skill.path) : skill.name;
          if (loaded.has(name)) continue;
          loaded.add(name);
          const loads = found.loads.get(kind) ?? [];
          found.loads.set(kind, [...loads, { skill, name, project: folder.project }]);
        }
    }
  }

  const fixed = (kind: ProviderKind, name: string) =>
    harnesses[kind].fixed ??
    (PLAIN_NAME.test(name) ? undefined : 'Its name has characters a switch cannot match.');
  const offIn = new Map(
    installed.map(({ harness }) => [
      harness,
      [...skillSwitches.offFor(harness, cwd), ...(harnesses[harness].off?.() ?? [])],
    ]),
  );
  const skills = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    skills,
    catalog: { harnesses: installed, skills: skills.map((skill) => entryOf(skill, offIn, fixed)) },
  };
}

const newSkill = (name: string): FoundSkill => ({ name, copies: [], loads: new Map() });

export const isPlainName = (name: string) => PLAIN_NAME.test(name);

const namesOf = (loads: readonly FoundLoad[]) => [...new Set(loads.map(({ name }) => name))];

/** How the switches name a skill: each name only in its project where that is all the harness uses. */
export function switchesOf({ loads }: FoundSkill, harness: ProviderKind): SwitchedOffSkill[] {
  const used = loads.get(harness) ?? [];
  return namesOf(used).map((name) => {
    const projects = used.filter((load) => load.name === name).map(({ project }) => project);
    // The outermost holds the others: a chat's project folders are inside each other.
    const project = projects.includes(undefined)
      ? undefined
      : projects.reduce((outer, dir) => ((dir?.length ?? 0) < (outer?.length ?? 0) ? dir : outer));
    return { harness, name, ...(project ? { project } : {}) };
  });
}

function entryOf(
  { name, copies, loads }: FoundSkill,
  offIn: ReadonlyMap<ProviderKind, readonly string[]>,
  fixedIn: (kind: ProviderKind, name: string) => string | undefined,
): SkillEntry {
  return {
    name,
    description: copies.find(({ skill }) => skill.description)?.skill.description ?? '',
    copies: copies.map(({ skill, places }) => ({
      id: copyIdOf(skill),
      places: [...places.values()],
    })),
    differs: new Set(copies.map(({ skill }) => skill.hash)).size > 1,
    loads: [...loads].map(([harness, used]) => {
      const off = offIn.get(harness) ?? [];
      const names = namesOf(used);
      const fixed = names.map((known) => fixedIn(harness, known)).find(Boolean);
      // A copy it finds twice, through a link, is one copy at the first place.
      const first = used.filter(
        ({ skill }, index) =>
          used.findIndex((other) => other.skill.realPath === skill.realPath) === index,
      );
      return {
        harness,
        from: first.map(({ skill }) => homeRelative(skill.path)),
        enabled: !names.every((known) => off.includes(known)),
        ...(fixed ? { fixed } : {}),
      };
    }),
  };
}

async function skillsUnder(folder: string, depth = 1): Promise<SkillOnDisk[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .filter(({ name }) => !name.startsWith('.') && name !== 'node_modules')
      .map(async ({ name }) => {
        const path = join(folder, name);
        const skill = await skillAt(path, depth > 1);
        if (skill) return [skill];
        return depth < MAX_DEPTH ? skillsUnder(path, depth + 1) : [];
      }),
  );
  return found.flat().sort((a, b) => a.path.localeCompare(b.path));
}

export async function folderIdentity(path: string): Promise<string> {
  // A new folder can be given the number of one that was deleted, but not its birth time.
  const { dev, ino, birthtimeNs } = await stat(path, { bigint: true });
  return [dev, ino, birthtimeNs].join(':');
}

/** What the page names a copy by: the same folder, with the same SKILL.md. */
export const copyIdOf = ({ realPath, identity, hash }: SkillOnDisk): string =>
  createHash('sha256').update([realPath, identity, hash].join('\0')).digest('hex');

async function skillAt(path: string, isNested: boolean): Promise<SkillOnDisk | undefined> {
  const file = join(path, 'SKILL.md');
  try {
    // A pipe or a device would never finish reading.
    if (!(await stat(file)).isFile()) return undefined;
    const text = await readFile(file, 'utf8');
    const { name, description } = frontmatter(text);
    const identity = await folderIdentity(path);
    return {
      path,
      realPath: await realpath(path),
      identity,
      name: name ?? basename(path),
      description: description ?? '',
      hash: createHash('sha256').update(text).digest('hex'),
      isNested,
    };
  } catch {
    // No SKILL.md, a broken link, or a folder this user cannot read.
    return undefined;
  }
}

function frontmatter(text: string): { name?: string; description?: string } {
  const [, yaml] = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text) ?? [];
  if (!yaml) return {};
  let fields: Record<string, unknown> | undefined;
  try {
    fields = objectValue(parse(yaml, { logLevel: 'error' }));
  } catch {
    // Many descriptions have an unquoted colon, which is not YAML. Harnesses read those line by line.
    fields = Object.fromEntries(
      [...yaml.matchAll(/^(name|description):[ \t]*(.+)$/gm)].map(([, key, value]) => [key, value]),
    );
  }
  const line = (value: unknown) =>
    typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() || undefined : undefined;
  return { name: line(fields?.name), description: line(fields?.description) };
}
