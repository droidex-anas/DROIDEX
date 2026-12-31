import {
  HARNESSES,
  type CanvasFrame,
  type CatalogListing,
  type ProviderKind,
  type SkillInfo,
} from '@droidex/protocol';
import {
  menuMatchRank,
  menuNameMatchRank,
  rankMenuCandidates,
} from '../../lib/composerMenuRanking';
import { VISUALIZE_COMMAND } from '../../lib/composePrompt';
import { catalogRowKey } from './composerCatalog';

import type { SlashCommand } from '../ComposerMenu';

// The most rows one group of a menu mounts; a search reaches the rest.
export const CATALOG_LIMIT = 40;
const FILE_LIMIT = 50;
// A file whose path matches the query but whose name does not still belongs in
// the list, below every file named for it.
const PATH_ONLY_RANK = 5;
/** Letters of its name before a teammate the user does not have joins the menu. */
const OFFER_AFTER = 2;

export interface ComposerTrigger {
  kind: 'slash' | 'file';
  query: string;
  /** Where the token starts in the draft, so running a row can replace it. */
  start: number;
  end: number;
}

// A `/` or `@` token the caret is still inside opens the menu on what follows it.
// A second slash makes the token a path, which names no skill or command.
export function composerTrigger(text: string, caret: number): ComposerTrigger | null {
  const upto = text.slice(0, caret);
  const m = /(^|\s)(\/[^\s/]*|@[^\s]*)$/.exec(upto);
  if (!m) return null;
  const token = m[2];
  return {
    kind: token.startsWith('/') ? 'slash' : 'file',
    query: token.slice(1),
    start: caret - token.length,
    end: caret,
  };
}

/**
 * A row the menu offers: an app command, a harness catalog entry, a file, a
 * canvas frame, or a component of the request kit's catalog.
 */
export type MenuItem =
  | { type: 'command'; command: SlashCommand }
  | { type: 'catalog'; item: SkillInfo }
  | { type: 'file'; path: string }
  | { type: 'frame'; frame: CanvasFrame }
  | { type: 'component'; entry: CatalogListing };

/**
 * What the open menu paints, in order. Section and group headings are text (a
 * plugin's group also carries the plugin, for its mark); rows are the only
 * things the keyboard and the pointer land on, and each carries its position
 * among the rows alone so navigation never counts headings.
 */
export type MenuEntry =
  | { kind: 'section'; key: string; text: string }
  | { kind: 'group'; key: string; text: string; plugin: SkillInfo | null }
  | { kind: 'row'; key: string; index: number; item: MenuItem };

export interface ComposerMenu {
  entries: MenuEntry[];
  rows: MenuItem[];
}

/** DROIDEX's client-run commands, scoped to the harness the composer is bound to. */
export interface ProviderAppCommands {
  provider: ProviderKind;
  commands: SlashCommand[];
}

/**
 * Stable across catalog updates, so a row that lands while the menu is open
 * neither moves the highlight nor remounts a row that is already painted.
 */
export function menuRowKey(item: MenuItem): string {
  if (item.type === 'command') return `command:${item.command.cmd}`;
  if (item.type === 'file') return `file:${item.path}`;
  if (item.type === 'frame') return frameRowKey(item.frame.designId);
  if (item.type === 'component') return componentRowKey(item.entry.name);
  return `catalog:${catalogRowKey(item.item)}`;
}

export function frameRowKey(designId: string): string {
  return `frame:${designId}`;
}

export function componentRowKey(name: string): string {
  return `component:${name}`;
}

const LOCATION_SCOPE = { project: 'repo', personal: 'user', builtin: 'system' } as const;

/** What a row calls itself: an app names itself for people, a skill by its name. */
export function catalogLabel(item: SkillInfo): string {
  return item.displayName ?? item.name;
}

/** Where a row comes from: `repo`, `user`, `system`, or the plugin that owns it. */
export function rowScope(item: SkillInfo): string {
  return item.scope ?? LOCATION_SCOPE[item.location];
}

// The scopes every harness shares, in the order the menu reads them. Any other
// scope is a plugin's name, and those rows group under the plugin instead.
const SHARED_SCOPES = ['repo', 'user', 'system'];

function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

interface GroupHeading {
  text: string;
  plugin: SkillInfo | null;
}

interface Group {
  /** Absent for the shared scopes, which read under the section label alone. */
  heading?: GroupHeading;
  rows: MenuItem[];
  rank: number;
}

interface Section {
  label: string;
  groups: Group[];
  rank: number;
}

// Commands match on their name alone, as they always have; skills, apps and
// plugins, whose names are terse, are also reachable through their description.
function rankCommands(query: string, commands: SlashCommand[]): MenuItem[] {
  return rankMenuCandidates(query, commands, (c) => ({ name: c.cmd.slice(1) }))
    .items.slice(0, CATALOG_LIMIT)
    .map((command) => ({ type: 'command', command }));
}

// The harness's own commands, less the built-ins one of DROIDEX's replaces; a
// user command with the same name is a custom command and stays.
function harnessCommands(commands: SlashCommand[], catalog: SkillInfo[]): SkillInfo[] {
  const superseded = new Set(
    commands.filter((c) => c.supersedesHarnessCommand).map((c) => c.cmd.slice(1).toLowerCase()),
  );
  return offerable(catalog, 'command').filter(
    (item) => rowScope(item) !== 'system' || !superseded.has(item.name.toLowerCase()),
  );
}

function rankHarnessCommands(
  query: string,
  commands: SlashCommand[],
  catalog: SkillInfo[],
): MenuItem[] {
  return catalogRows(
    rankMenuCandidates(query, harnessCommands(commands, catalog), (item) => ({
      name: item.name,
    })).items.slice(0, CATALOG_LIMIT),
  );
}

// A row a prompt cannot invoke is not offered; the catalog still carries it, so
// a plugin can name the group its skills belong to.
function isInvocable(item: SkillInfo): boolean {
  return item.userInvocable !== false && item.enabled !== false;
}

function offerable(catalog: SkillInfo[], kind: SkillInfo['kind']): SkillInfo[] {
  return catalog.filter((item) => item.kind === kind && isInvocable(item));
}

function rankCatalog(query: string, items: SkillInfo[]): SkillInfo[] {
  return rankMenuCandidates(query, items, (item) => ({
    name: item.name,
    description: item.description,
  })).items.slice(0, CATALOG_LIMIT);
}

function catalogRows(items: SkillInfo[]): MenuItem[] {
  return items.map((item) => ({ type: 'catalog', item }));
}

// Rank of the best row in a list. Ranked lists are already sorted, so the first
// row carries it; an empty list stays out of the way.
function bestRank(query: string, rows: MenuItem[]): number {
  const first = rows.at(0);
  if (!first) return Number.POSITIVE_INFINITY;
  if (first.type === 'file') return fileRank(query, first.path);
  if (first.type === 'frame') return menuMatchRank(query, { name: first.frame.name });
  if (first.type === 'component') return menuMatchRank(query, { name: first.entry.name });
  if (first.type === 'command') return menuMatchRank(query, { name: first.command.cmd.slice(1) });
  return menuMatchRank(query, { name: first.item.name, description: first.item.description });
}

// Files rank on their name the way catalog rows do, so `@` can lead with an app
// named exactly for the query and otherwise keeps files first.
function fileRank(query: string, path: string): number {
  const rank = menuMatchRank(query, { name: basename(path) });
  return Number.isFinite(rank) ? rank : PATH_ONLY_RANK;
}

function group(rows: MenuItem[], query: string, heading?: GroupHeading): Group {
  return { ...(heading === undefined ? {} : { heading }), rows, rank: bestRank(query, rows) };
}

function section(label: string, groups: Group[], query: string): Section[] {
  const filled = orderByRank(
    query,
    groups.filter((g) => g.rows.length > 0),
  );
  if (filled.length === 0) return [];
  return [{ label, groups: filled, rank: Math.min(...filled.map((g) => g.rank)) }];
}

// A query re-orders sections and groups so the best match leads the whole menu;
// without one the canonical order stands. The sort is stable, so ties keep it.
function orderByRank<T extends { rank: number }>(query: string, items: T[]): T[] {
  if (query.trim() === '') return items;
  return [...items].sort((a, b) => a.rank - b.rank);
}

/**
 * Skills read by where they come from: the scopes every harness shares first,
 * then one sub-labelled group per plugin. Claude's user skills, Codex's repo
 * skills and Droid's own land in the shared groups; a plugin's skills stay
 * together under the plugin's display name.
 */
function skillGroups(query: string, catalog: SkillInfo[]): Group[] {
  const ranked = rankCatalog(query, offerable(catalog, 'skill'));
  const shared = SHARED_SCOPES.map((scope) =>
    group(catalogRows(ranked.filter((item) => rowScope(item) === scope)), query),
  );
  const plugins = new Map<string, SkillInfo[]>();
  for (const item of ranked) {
    const scope = rowScope(item);
    if (SHARED_SCOPES.includes(scope)) continue;
    plugins.set(scope, [...(plugins.get(scope) ?? []), item]);
  }
  const byPlugin = [...plugins]
    .map(([scope, items]) => group(catalogRows(items), query, pluginHeading(scope, catalog)))
    .sort((a, b) => (a.heading?.text ?? '').localeCompare(b.heading?.text ?? ''));
  return [...shared, ...byPlugin];
}

// A plugin's own display name and mark when the catalog carries the plugin
// itself, otherwise the name its skills were tagged with.
function pluginHeading(scope: string, catalog: SkillInfo[]): GroupHeading {
  const plugin = catalog.find((item) => item.kind === 'plugin' && item.name === scope) ?? null;
  return { text: plugin?.displayName ?? scope, plugin };
}

function flatten(sections: Section[]): ComposerMenu {
  const entries: MenuEntry[] = [];
  const rows: MenuItem[] = [];
  for (const s of sections) {
    entries.push({ kind: 'section', key: `section:${s.label}`, text: s.label });
    for (const g of s.groups) {
      if (g.heading !== undefined) {
        entries.push({
          kind: 'group',
          key: `group:${s.label}:${g.heading.text}`,
          text: g.heading.text,
          plugin: g.heading.plugin,
        });
      }
      for (const item of g.rows) {
        entries.push({ kind: 'row', key: menuRowKey(item), index: rows.length, item });
        rows.push(item);
      }
    }
  }
  return { entries, rows };
}

export interface ComposerMenuSources {
  /** DROIDEX's own client-run commands and the harness they are scoped to. */
  commands: ProviderAppCommands;
  /** Catalog rows as far as they have landed; rows for other harnesses never paint. */
  catalog: SkillInfo[];
  /** DROIDEX's own tools this chat has, whatever its harness. */
  appTools: SkillInfo[];
  /** The saved teammates this chat can hand work to. */
  teammates: SkillInfo[];
  /** The ready-made ones not yet on the team, which picking adds. */
  offers: SkillInfo[];
  /** The services the user connected that this chat can use. */
  connectors: SkillInfo[];
  files: string[];
  /** The frames of the chat's canvas, which `@` tags in the next prompt. */
  frames: readonly CanvasFrame[];
  /** The catalog of the kit the next request runs under, which `@` tags too. */
  components: readonly CatalogListing[];
}

/** Whether `query` is a teammate's whole name and starts no other's. */
export function isTypedOut(query: string, teammates: readonly SkillInfo[]): boolean {
  const typed = query.toLowerCase();
  const started = teammates.filter(({ name }) => name.toLowerCase().startsWith(typed));
  return started.length === 1 && started[0].name.length === query.length;
}

/**
 * The menu for what has been typed so far. An empty result closes the menu, so a
 * query that matches nothing gets out of the way.
 */
export function composerMenu(trigger: ComposerTrigger, sources: ComposerMenuSources): ComposerMenu {
  const { query } = trigger;
  const { provider, commands: appCommands } = sources.commands;
  const scopedCatalog = sources.catalog.filter((item) => item.provider === provider);
  if (trigger.kind === 'file')
    return flatten(mentionSections(query, { ...sources, catalog: scopedCatalog }));
  const named = exactlyNamed(query, appCommands, scopedCatalog);
  return flatten(slashSections(query, provider, named.commands, named.catalog));
}

/**
 * What the plus menu offers from the bound harness: the commands and skills
 * `/` lists, and the plugins and apps `@` lists.
 */
export function harnessOffer(
  { provider, commands }: ProviderAppCommands,
  catalog: SkillInfo[],
): { commands: SkillInfo[]; skills: SkillInfo[]; plugins: SkillInfo[] } {
  const scoped = catalog.filter((item) => item.provider === provider);
  return {
    commands: harnessCommands(commands, scoped),
    skills: offerable(scoped, 'skill'),
    plugins: [...offerable(scoped, 'plugin'), ...offerable(scoped, 'app')],
  };
}

function isNamed(name: string, query: string): boolean {
  return name.toLowerCase() === query.toLowerCase();
}

// A `/name` typed out in full narrows the menu to the rows it names, so the
// fuzzy matches around it stop competing once the writer knows what they want.
function exactlyNamed(
  query: string,
  commands: SlashCommand[],
  catalog: SkillInfo[],
): { commands: SlashCommand[]; catalog: SkillInfo[] } {
  const namedCommands = commands.filter((c) => isNamed(c.cmd.slice(1), query));
  const namedCatalog = catalog.filter(
    (item) =>
      (item.kind === 'skill' || item.kind === 'command') &&
      isInvocable(item) &&
      isNamed(item.name, query),
  );
  if (namedCommands.length === 0 && namedCatalog.length === 0) return { commands, catalog };
  // Plugins stay so a named plugin skill still groups under its plugin's name.
  const plugins = catalog.filter((item) => item.kind === 'plugin');
  return { commands: namedCommands, catalog: [...namedCatalog, ...plugins] };
}

/**
 * The chip a space turns a fully typed `/name` into: the one skill it names, or
 * the Visualize command, which stages a chip too. Other commands keep the space
 * as text, since what follows them is their argument. Only a name that opens the
 * draft is one by typing alone; mid-sentence it is a word until it is picked.
 */
export function chipNamedBy(trigger: ComposerTrigger, menu: ComposerMenu): MenuItem | null {
  if (trigger.kind !== 'slash' || trigger.start > 0 || menu.rows.length !== 1) return null;
  const row = menu.rows[0];
  if (row.type === 'catalog' && row.item.kind === 'skill') {
    return isNamed(row.item.name, trigger.query) ? row : null;
  }
  if (row.type === 'command' && row.command.cmd === VISUALIZE_COMMAND.cmd) {
    return isNamed(row.command.cmd.slice(1), trigger.query) ? row : null;
  }
  return null;
}

function slashSections(
  query: string,
  provider: ProviderKind,
  commands: SlashCommand[],
  catalog: SkillInfo[],
): Section[] {
  return orderByRank(query, [
    ...section(
      `${HARNESSES[provider].shortName} commands`,
      [group(rankHarnessCommands(query, commands, catalog), query)],
      query,
    ),
    ...section('App commands', [group(rankCommands(query, commands), query)], query),
    ...section('Skills', skillGroups(query, catalog), query),
  ]);
}

// A chat on a canvas reads its frames first: there, `@` most often means one,
// and then a component of its kit.
function mentionSections(
  query: string,
  {
    catalog,
    appTools,
    teammates,
    offers,
    connectors,
    files,
    frames,
    components,
  }: ComposerMenuSources,
): Section[] {
  const asked = offers.filter(
    ({ name }) => query.length >= OFFER_AFTER && name.toLowerCase().startsWith(query.toLowerCase()),
  );
  const byKind = (kind: SkillInfo['kind']) =>
    group(catalogRows(rankCatalog(query, offerable(catalog, kind))), query);
  return orderByRank(query, [
    ...section('Frames', [group(frameRows(query, frames), query)], query),
    ...section('Components', [group(componentRows(query, components), query)], query),
    ...section('Teammates', [group(catalogRows(rankCatalog(query, teammates)), query)], query),
    ...section('DROIDEX', [group(catalogRows(rankCatalog(query, appTools)), query)], query),
    ...section('Connectors', [group(catalogRows(rankCatalog(query, connectors)), query)], query),
    ...section('Files', [group(fileRows(query, files), query)], query),
    ...section('Apps', [byKind('app')], query),
    ...section('Plugins', [byKind('plugin')], query),
    ...section('Add to your team', [group(catalogRows(asked), query)], query),
  ]);
}

function frameRows(query: string, frames: readonly CanvasFrame[]): MenuItem[] {
  return rankMenuCandidates(query, frames, (frame) => ({ name: frame.name }))
    .items.slice(0, CATALOG_LIMIT)
    .map((frame) => ({ type: 'frame', frame }));
}

function componentRows(query: string, components: readonly CatalogListing[]): MenuItem[] {
  return rankMenuCandidates(query, components, (entry) => ({ name: entry.name }))
    .items.slice(0, CATALOG_LIMIT)
    .map((entry) => ({ type: 'component', entry }));
}

function compareFileScores(
  a: { rank: number; length: number; index: number },
  b: { rank: number; length: number; index: number },
): number {
  return a.rank - b.rank || a.length - b.length || a.index - b.index;
}

function fileRows(query: string, files: string[]): MenuItem[] {
  return matchFiles(query, files).map((path) => ({ type: 'file', path }));
}

/** The paths that best match what was typed, a file's own name before its folders. */
export function matchFiles(query: string, files: readonly string[]): string[] {
  const filterQuery = query.toLowerCase();
  const rankQuery = query.trim().toLowerCase();
  const top: { path: string; rank: number; length: number; index: number }[] = [];
  for (let index = 0; index < files.length; index += 1) {
    const path = files[index];
    const lower = path.toLowerCase();
    if (!lower.includes(filterQuery)) continue;
    const slash = lower.lastIndexOf('/');
    const nameRank = menuNameMatchRank(rankQuery, slash >= 0 ? lower.slice(slash + 1) : lower);
    const scored = {
      path,
      rank: Number.isFinite(nameRank) ? nameRank : PATH_ONLY_RANK,
      length: path.length,
      index,
    };
    if (top.length === FILE_LIMIT && compareFileScores(scored, top[FILE_LIMIT - 1]) >= 0) continue;
    let at = top.length;
    while (at > 0 && compareFileScores(scored, top[at - 1]) < 0) at -= 1;
    top.splice(at, 0, scored);
    if (top.length > FILE_LIMIT) top.pop();
  }
  return top.map(({ path }) => path);
}
