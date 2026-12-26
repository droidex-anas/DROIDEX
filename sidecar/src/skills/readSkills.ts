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
  name: string;
  description: string;
  hash: string;
  isNested: boolean;
}

interface FoundCopy {
  skill: SkillOnDisk;
  places: Map<string, { place: SkillPlace; project?: string }>;
  usedBy: Set<ProviderKind>;
}

/** Every copy of the skills with one name. */
export interface FoundSkill {
  name: string;
  copies: FoundCopy[];
  /** What each harness that loads it calls it. */
  namedBy: Map<ProviderKind, Set<string>>;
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
    if (!copy) found.copies.push((copy = { skill, places: new Map(), usedBy: new Set() }));
    const known = copy.places.get(skill.path)?.place;
    const owner = known?.owner ?? (folder.own ? harness : undefined);
    const ownScope = folder.project ? 'project' : 'user';
    const place: SkillPlace = {
      path: homeRelative(skill.path),
      scope: folder.path === shared ? 'shared' : ownScope,
      ...(owner ? { owner } : {}),
    };
    copy.places.set(skill.path, { place, project: folder.project });
    return { found, copy };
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
          const { found, copy } = add(skill, folder, kind);
          const name = harness.namedByFolder ? basename(skill.path) : skill.name;
          if (loaded.has(name)) continue;
          loaded.add(name);
          copy.usedBy.add(kind);
          const names = found.namedBy.get(kind) ?? new Set();
          found.namedBy.set(kind, names.add(name));
        }
    }
  }

  const fixed = (kind: ProviderKind, name: string) =>
    harnesses[kind].fixed ??
    (PLAIN_NAME.test(name) ? undefined : 'Its name has characters a switch cannot match.');
  const skills = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    skills,
    catalog: { harnesses: installed, skills: skills.map((skill) => entryOf(skill, cwd, fixed)) },
  };
}

const newSkill = (name: string): FoundSkill => ({ name, copies: [], namedBy: new Map() });

export const isPlainName = (name: string) => PLAIN_NAME.test(name);

/** How the switches name a skill: only in its project where nothing else has it. */
export function switchesOf(skill: FoundSkill, harness: ProviderKind): SwitchedOffSkill[] {
  const projects = skill.copies
    .filter(({ usedBy }) => usedBy.has(harness))
    .flatMap(({ places }) => [...places.values()].map(({ project }) => project));
  // The outermost holds the others: a chat's project folders are inside each other.
  const project = projects.includes(undefined)
    ? undefined
    : projects.reduce((outer, dir) => ((dir?.length ?? 0) < (outer?.length ?? 0) ? dir : outer));
  return [...(skill.namedBy.get(harness) ?? [])].map((name) => ({
    harness,
    name,
    ...(project ? { project } : {}),
  }));
}

function entryOf(
  { name, copies, namedBy }: FoundSkill,
  cwd: string | undefined,
  fixedIn: (kind: ProviderKind, name: string) => string | undefined,
): SkillEntry {
  return {
    name,
    description: copies.find(({ skill }) => skill.description)?.skill.description ?? '',
    copies: copies.map(({ places, usedBy }) => ({
      places: [...places.values()].map(({ place }) => place),
      usedBy: [...usedBy],
    })),
    differs: new Set(copies.map(({ skill }) => skill.hash)).size > 1,
    loads: [...namedBy].map(([harness, names]) => {
      const off = skillSwitches.offFor(harness, cwd);
      const fixed = [...names].map((known) => fixedIn(harness, known)).find(Boolean);
      return {
        harness,
        enabled: fixed !== undefined || ![...names].every((known) => off.includes(known)),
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

async function skillAt(path: string, isNested: boolean): Promise<SkillOnDisk | undefined> {
  const file = join(path, 'SKILL.md');
  try {
    // A pipe or a device would never finish reading.
    if (!(await stat(file)).isFile()) return undefined;
    const text = await readFile(file, 'utf8');
    const { name, description } = frontmatter(text);
    return {
      path,
      realPath: await realpath(path),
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
