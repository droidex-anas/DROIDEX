import {
  PROJECT_HARNESSES,
  type ProjectPlan,
  type ProjectPlanTask,
  type ProjectTaskState,
  type ProviderKind,
} from '@droidex/protocol';

import type { ProjectRecord, ProjectWake } from './types.js';

export const PROJECT_PROSE_GUIDE =
  'In anything a person reads, call a task by its title and a worker by its own title or its task’s title. Ids like T1 and W2 and role names belong only in tool arguments and file paths.';

/* The grammars of the files in a Project folder. Every file is Markdown with
   `key: value` lines under a fixed first heading. A value may run on over the
   following lines; a continuation line that could be read as a key is
   indented by two spaces, which the reader takes off again. Refusals say what
   to change, because the lead reads them and fixes its own file. */

export type Parsed<T> = { ok: true; value: T } | { ok: false; problems: string[] };

interface Line {
  number: number;
  text: string;
}

const KEY_LINE = /^([a-z][a-z ]*[a-z]):(?: |$)(.*)$/;
const TASK_ID = /^T[1-9]\d*$/;

function lines(text: string): Line[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line, index) => ({ number: index + 1, text: line.trimEnd() }));
}

/** The lines under the document's first heading, which must read `heading`. */
function body(text: string, heading: RegExp, expected: string, problems: string[]) {
  const all = lines(text);
  const first = all.findIndex((line) => line.text.trim());
  const match = heading.exec(all[first]?.text ?? '');
  if (!match) problems.push(`The first line must read "${expected}".`);
  return { match, rest: all.slice(first + 1) };
}

/** Splits lines at each `## ` heading. */
function sections(rest: Line[]) {
  const before: Line[] = [];
  const found: { heading: Line; lines: Line[] }[] = [];
  for (const line of rest) {
    if (line.text.startsWith('## ')) found.push({ heading: line, lines: [] });
    else (found.at(-1)?.lines ?? before).push(line);
  }
  return { before, found };
}

function fields<Key extends string>(
  source: Line[],
  known: readonly Key[],
  where: string,
  problems: string[],
): Map<Key, string> {
  const values = new Map<Key, string[]>();
  let current: string[] | undefined;
  for (const { number, text } of source) {
    const key = KEY_LINE.exec(text);
    if (key) {
      const [, written = '', value = ''] = key;
      const name = known.find((candidate) => candidate === written);
      current = undefined;
      if (!name)
        problems.push(
          `${where}, line ${String(number)}: unknown key "${written}". Known keys: ${known.join(', ')}. Indent a continuation line that starts with a word and a colon.`,
        );
      else if (values.has(name))
        problems.push(`${where}, line ${String(number)}: "${name}" appears twice.`);
      else values.set(name, (current = [value]));
    } else if (current) current.push(text.startsWith('  ') ? text.slice(2) : text);
    else if (text.trim())
      problems.push(
        `${where}, line ${String(number)}: text outside a field. Start each field with "key: value".`,
      );
  }
  return new Map([...values].map(([key, value]) => [key, value.join('\n').trim()]));
}

/** `- item` lines, or the word `none` for an empty list; undefined when it is neither. */
function list(value: string): string[] | undefined {
  if (value === 'none') return [];
  const items = value.split('\n').filter((line) => line.trim());
  if (!items.length || !items.every((item) => item.startsWith('- '))) return undefined;
  return items.map((item) => item.slice(2).trim());
}

function harness(value: string | undefined): ProviderKind | undefined {
  return PROJECT_HARNESSES.find((kind) => kind === value);
}

function result<T>(problems: string[], value: T): Parsed<T> {
  return problems.length ? { ok: false, problems } : { ok: true, value };
}

/** A value written so that `fields` reads it back verbatim. */
function field(key: string, value: string): string {
  const [first = '', ...more] = value.replace(/\r\n?/g, '\n').split('\n');
  return [`${key}: ${first}`, ...more.map((line) => `  ${line}`)].join('\n');
}

// PLAN.md

const PLAN_KEYS = ['owner', 'harness', 'order', 'reviews', 'done when', 'assumptions'] as const;

export function renderPlan(plan: ProjectPlan): string {
  return [
    '# PLAN',
    field('goal', plan.goal),
    ...plan.tasks.flatMap((task) => [
      '',
      `## ${task.id}: ${task.title}`,
      field('owner', task.owner),
      `harness: ${task.harness}`,
      `order: ${String(task.order)}`,
      ...(task.reviews ? [`reviews: ${task.reviews}`] : []),
      field('done when', task.doneWhen),
      ...(task.assumptions.length
        ? ['assumptions:', ...task.assumptions.map((item) => `- ${item}`)]
        : ['assumptions: none']),
    ]),
    '',
  ].join('\n');
}

export function parsePlan(text: string): Parsed<ProjectPlan> {
  const problems: string[] = [];
  const { rest } = body(text, /^# PLAN$/, '# PLAN', problems);
  const { before, found } = sections(rest);
  const goal = fields(before, ['goal'] as const, 'PLAN.md', problems).get('goal');
  if (!goal) problems.push('PLAN.md needs a "goal:" line with the goal in the user\'s words.');
  if (!found.length) problems.push('PLAN.md needs at least one task.');
  const tasks: ProjectPlanTask[] = [];
  for (const section of found) {
    const heading = /^## (T[1-9]\d*): (.+)$/.exec(section.heading.text);
    if (!heading) {
      problems.push(
        `PLAN.md, line ${String(section.heading.number)}: a task heading reads "## T1: <title>".`,
      );
      continue;
    }
    const [, id = '', title = ''] = heading;
    if (tasks.some((task) => task.id === id)) problems.push(`${id} appears twice in PLAN.md.`);
    const values = fields(section.lines, PLAN_KEYS, id, problems);
    const owner = values.get('owner');
    const taskHarness = harness(values.get('harness'));
    const order = values.get('order');
    const reviews = values.get('reviews');
    const doneWhen = values.get('done when');
    const assumptions = list(values.get('assumptions') ?? '');
    if (!owner) problems.push(`${id} needs an "owner:" line naming its role, such as builder.`);
    if (!taskHarness)
      problems.push(
        `${id} needs a "harness:" line naming one of ${PROJECT_HARNESSES.join(', ')}; it has "${values.get('harness') ?? ''}".`,
      );
    if (!order || !/^[1-9]\d*$/.test(order) || !Number.isSafeInteger(Number(order)))
      problems.push(`${id} needs an "order:" line with a whole number from 1.`);
    if (reviews !== undefined && !TASK_ID.test(reviews))
      problems.push(`${id}: "reviews:" names one task id, such as T1.`);
    if (!doneWhen)
      problems.push(`${id} needs a "done when:" line with a check someone can run or see.`);
    if (!assumptions)
      problems.push(`${id} needs "assumptions:" with "- " lines, or the word none.`);
    if (owner && taskHarness && order && doneWhen && assumptions)
      tasks.push({
        id,
        title: title.trim(),
        owner,
        harness: taskHarness,
        order: Number(order),
        ...(reviews ? { reviews } : {}),
        doneWhen,
        assumptions,
      });
  }
  for (const task of tasks) {
    if (!task.reviews) continue;
    const reviewed = tasks.find((other) => other.id === task.reviews);
    if (task.reviews === task.id) problems.push(`${task.id} cannot review itself.`);
    else if (!reviewed)
      problems.push(`${task.id} reviews ${task.reviews}, which is not in the plan.`);
    else if (reviewed.harness === task.harness)
      problems.push(
        `${task.id} reviews ${reviewed.id} on the same harness (${task.harness}); a review runs on another harness.`,
      );
  }
  return result(problems, { goal: goal ?? '', tasks });
}

// TEAM.md

interface TeamRoute {
  /** The kind of task, in the user's words. */
  kind: string;
  /** Preferred first. */
  harnesses: ProviderKind[];
}

export interface Team {
  rules: string[];
  decisions: string[];
  routing: TeamRoute[];
}

const TEAM_SECTIONS = ['Rules', 'Decisions', 'Routing'] as const;

function teamBullets(lines: Line[], problems?: string[]) {
  const entries: Line[] = [];
  for (const { number, text: line } of lines) {
    if (!line.trim()) continue;
    if (line.startsWith('- ')) entries.push({ number, text: line.slice(2).trim() });
    else if (line.startsWith('  ') && entries.length)
      entries[entries.length - 1].text += `\n${line.slice(2)}`;
    else problems?.push(`TEAM.md, line ${String(number)}: each entry is a "- " line.`);
  }
  return entries;
}

function teamEntries(text: string, problems: string[]) {
  const { rest } = body(text, /^# TEAM$/, '# TEAM', problems);
  const { before, found } = sections(rest);
  if (before.some((line) => line.text.trim()))
    problems.push('TEAM.md holds only the sections Rules, Decisions and Routing.');
  const items = new Map<string, { heading: Line; entries: Line[]; last: number }>();
  for (const section of found) {
    const name = section.heading.text.slice(3).trim();
    if (!TEAM_SECTIONS.some((known) => known === name)) {
      problems.push(
        `TEAM.md, line ${String(section.heading.number)}: unknown section "${name}". Use ${TEAM_SECTIONS.join(', ')}.`,
      );
      continue;
    }
    if (items.has(name)) problems.push(`TEAM.md has the section ${name} twice.`);
    const entries = teamBullets(section.lines, problems);
    const last =
      section.lines.findLast((line) => line.text.trim())?.number ?? section.heading.number;
    items.set(name, { heading: section.heading, entries, last });
  }
  for (const name of TEAM_SECTIONS)
    if (!items.has(name)) problems.push(`TEAM.md needs a "## ${name}" section, even empty.`);
  return items;
}

function teamRoute(entry: string): TeamRoute | undefined {
  const route = /^([^:\n]+):\s*(.+)$/s.exec(entry);
  if (!route) return undefined;
  const harnesses = route[2].split(',').map((name) => harness(name.trim()));
  if (!harnesses.every((kind) => kind !== undefined) || new Set(harnesses).size < harnesses.length)
    return undefined;
  return { kind: route[1].trim(), harnesses };
}

/** Ranking can use complete preferences while the rest of TEAM.md is still a draft. */
export function parseTeamRouting(text: string): TeamRoute[] {
  const routing: TeamRoute[] = [];
  for (const section of sections(lines(text)).found) {
    if (section.heading.text.slice(3).trim() !== 'Routing') continue;
    for (const { text } of teamBullets(section.lines)) {
      const route = teamRoute(text);
      if (route) routing.push(route);
    }
  }
  return routing;
}

export function parseTeam(text: string): Parsed<Team> {
  const problems: string[] = [];
  const items = teamEntries(text, problems);
  const routing: TeamRoute[] = [];
  for (const { text: entry } of items.get('Routing')?.entries ?? []) {
    const route = teamRoute(entry);
    if (!route)
      problems.push(
        `TEAM.md routing "${entry}" reads "- <kind of task>: <harness>, <harness>", with harnesses from ${PROJECT_HARNESSES.join(', ')}, each once.`,
      );
    else routing.push(route);
  }
  return result(problems, {
    rules: items.get('Rules')?.entries.map((entry) => entry.text) ?? [],
    decisions: items.get('Decisions')?.entries.map((entry) => entry.text) ?? [],
    routing,
  });
}

export function renderTeam(team: Team): string {
  const entries = (values: string[]) =>
    values.map((value) => `- ${value.split('\n').join('\n  ')}`);
  return [
    '# TEAM',
    '',
    '## Rules',
    ...entries(team.rules),
    '',
    '## Decisions',
    ...entries(team.decisions),
    '',
    '## Routing',
    ...entries(team.routing.map((route) => `${route.kind}: ${route.harnesses.join(', ')}`)),
    '',
  ].join('\n');
}

export function editTeamLine(
  content: string,
  section: 'rules' | 'decisions' | 'routing',
  text: string,
  replaces?: string,
): string {
  const problems: string[] = [];
  const items = teamEntries(content, problems);
  if (problems.length) throw new Error(problems.join('\n'));
  const name = section[0].toUpperCase() + section.slice(1);
  const group = items.get(name);
  if (!group) throw new Error(`TEAM.md needs a "## ${name}" section, even empty.`);
  const old = group.entries.find((entry) => entry.text === replaces);
  if (replaces !== undefined && !old)
    throw new Error(`TEAM.md has no ${name} line "${replaces}". Leave replaces out to add a line.`);
  const exists = group.entries.some((entry) => entry.text === text);
  if (replaces === text || (!old && exists)) return content;
  // Keep every untouched line, including its own terminator and trailing whitespace.
  const raw = content.split(/(?<=\n)|(?<=\r)(?!\n)/);
  if (old) {
    const index = old.number - 1;
    if (exists) raw.splice(index, 1);
    else raw[index] = `- ${text}${/[\r\n]+$/.exec(raw[index])?.[0] ?? ''}`;
  } else {
    const eol = /[\r\n]+$/.exec(raw[group.heading.number - 1])?.[0] ?? '\n';
    const terminated = /[\r\n]$/.test(raw[group.last - 1]);
    raw.splice(group.last, 0, terminated ? `- ${text}${eol}` : `${eol}- ${text}`);
  }
  return raw.join('');
}

// tasks/T<n>/BRIEF.md

const BRIEF_KEYS = [
  'goal',
  'your words',
  'task',
  'done when',
  'context',
  'already decided',
  'may touch',
  'ports',
  'needs a yes',
  'when done',
] as const;

type BriefKey = (typeof BRIEF_KEYS)[number];

export interface Brief {
  taskId: string;
  title: string;
  /** `ports` is absent when the task runs nothing that listens. */
  fields: Record<Exclude<BriefKey, 'ports'>, string> & { ports?: string };
}

export function parseBrief(text: string, taskId: string): Parsed<Brief> {
  const problems: string[] = [];
  const { match, rest } = body(text, /^# (T[1-9]\d*): (.+)$/, `# ${taskId}: <title>`, problems);
  if (match && match[1] !== taskId)
    problems.push(`This is the brief of ${taskId}; its heading names ${match[1]}.`);
  const values = fields(rest, BRIEF_KEYS, `${taskId} brief`, problems);
  const value = (key: BriefKey) => {
    const found = values.get(key);
    if (!found && key !== 'ports')
      problems.push(
        `The brief of ${taskId} needs a "${key}:" line; write none when there is nothing.`,
      );
    return found ?? '';
  };
  const parsed: Brief['fields'] = {
    goal: value('goal'),
    'your words': value('your words'),
    task: value('task'),
    'done when': value('done when'),
    context: value('context'),
    'already decided': value('already decided'),
    'may touch': value('may touch'),
    'needs a yes': value('needs a yes'),
    'when done': value('when done'),
  };
  const ports = values.get('ports');
  return result(problems, {
    taskId,
    title: match?.[2]?.trim() ?? '',
    fields: ports ? { ...parsed, ports } : parsed,
  });
}

export function renderBrief(brief: Brief): string {
  const values: Partial<Record<BriefKey, string>> = brief.fields;
  return [
    `# ${brief.taskId}: ${brief.title}`,
    ...BRIEF_KEYS.flatMap((key) => {
      const value = values[key];
      return value === undefined ? [] : [field(key, value)];
    }),
    '',
  ].join('\n');
}

// tasks/T<n>/HANDOFF.md

export const HANDOFF_STATUSES = ['working', 'done', 'blocked', 'needs input', 'stopped'] as const;

type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

const HANDOFF_KEYS = [
  'status',
  'updated',
  'check',
  'summary',
  'changed',
  'decisions',
  'tried and dropped',
  'left',
  'gotchas',
  'question',
] as const;

export type Handoff = Partial<Record<(typeof HANDOFF_KEYS)[number], string>> & {
  status: HandoffStatus;
  updated: string;
};

export function renderHandoff(taskId: string, handoff: Handoff): string {
  return [
    `# ${taskId} handoff`,
    ...HANDOFF_KEYS.flatMap((key) => {
      const value = handoff[key];
      return value === undefined ? [] : [field(key, value)];
    }),
    '',
  ].join('\n');
}

export function parseHandoff(text: string, taskId: string): Parsed<Handoff> {
  const problems: string[] = [];
  const { rest } = body(text, new RegExp(`^# ${taskId} handoff$`), `# ${taskId} handoff`, problems);
  const values = fields(rest, HANDOFF_KEYS, `${taskId} handoff`, problems);
  const status = HANDOFF_STATUSES.find((candidate) => candidate === values.get('status'));
  const updated = values.get('updated');
  const question = values.get('question');
  if (!status)
    problems.push(`The handoff needs "status:" set to one of ${HANDOFF_STATUSES.join(', ')}.`);
  if (!updated)
    problems.push('The handoff needs an "updated:" line with when it was last updated.');
  if (status === 'needs input' && !question)
    problems.push('A handoff that needs input says what in a "question:" line.');
  return result(problems, {
    ...Object.fromEntries(values),
    status: status ?? 'working',
    updated: updated ?? '',
  });
}

// A worker's report message

type ReportStatus = Exclude<HandoffStatus, 'working'>;

interface Report {
  /** The worker's own lines, without a heading or `needs:` line. */
  lines: string[];
  /** The question of a needs input report, from its `needs:` line. */
  needs?: string;
}

/** The lead reads a `T<n> <status>` line, then at most five more. */
const REPORT_LINES = 6;
const SEPARATORS = /^[\s:.,;!\u2013\u2014-]+/;

function reportOpening(line: string): string {
  let opening = line
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/\s*#+$/, '');
  for (;;) {
    const wrapped = /^(\*{1,3}|_{1,3}|`{1,3})(.+?)\1(.*)$/.exec(opening);
    if (!wrapped) return opening;
    opening = wrapped[2].trim() + wrapped[3];
  }
}

/** A status the line opens with, and the text after it. */
function leadingStatus(line: string, hasTaskId: boolean) {
  for (const status of HANDOFF_STATUSES) {
    if (line.slice(0, status.length).toLowerCase() !== status) continue;
    const after = line.slice(status.length);
    // Without a task id, "Stopped the server" is a sentence, but "Done: ..." or "Done." is a heading.
    if (after && !(hasTaskId ? /^[^\p{L}\p{N}]/u : /^\s*[:.!\u2013\u2014-]/u).test(after)) continue;
    return { status, rest: after.replace(SEPARATORS, '') };
  }
  return undefined;
}

/**
 * Reads a worker's plain-English report. A heading the worker wrote anyway,
 * such as "T1 done" or "Done:", is taken off; one that names another task or
 * another status is refused, because the lead could not tell which is true.
 */
export function parseReport(text: string, taskId: string, status: ReportStatus): Parsed<Report> {
  const refuse = (problem: string): Parsed<Report> => ({ ok: false, problems: [problem] });
  const [first = '', ...rest] = text.replace(/\r\n?/g, '\n').trim().split('\n');
  let opening = reportOpening(first);
  const head = /^(T[1-9]\d*)(?![\p{L}\p{N}])(.*)$/iu.exec(opening);
  if (head) {
    const [, named = '', after = ''] = head;
    if (named.toUpperCase() !== taskId)
      return refuse(`This report names ${named}, but your task is ${taskId}.`);
    opening = reportOpening(after.replace(SEPARATORS, ''));
  }
  const heading = leadingStatus(opening, head !== null);
  if (heading && heading.status !== status)
    return refuse(`Your report says ${heading.status} but status is ${status}. Make them match.`);
  if (heading) opening = heading.rest;
  else if (!head) opening = first.trim();
  const lines: string[] = [];
  let needs: string | undefined;
  for (const line of [opening, ...rest].map((entry) => entry.trimEnd())) {
    const asked = /^needs:\s*(.*)$/i.exec(line.trim())?.[1]?.trim();
    if (asked !== undefined && status === 'needs input') needs ??= asked || undefined;
    else if (line.trim()) lines.push(line);
  }
  return { ok: true, value: { lines, ...(needs ? { needs } : {}) } };
}

/** The report as the lead reads it: its heading, then the worker's lines, folded to fit. */
export function renderReport(taskId: string, status: ReportStatus, report: Report): string {
  const needs = report.needs?.replace(/\s*[\r\n]\s*/g, ' ');
  const room = REPORT_LINES - 1 - (needs ? 1 : 0);
  return [
    `${taskId} ${status}`,
    ...foldLines(report.lines, room),
    ...(needs ? [`needs: ${needs}`] : []),
  ].join('\n');
}

/** At most `max` lines: the ones past the limit join the last kept line, so nothing is lost. */
export function foldLines(lines: readonly string[], max: number): string[] {
  if (lines.length <= max) return [...lines];
  const tail = lines
    .slice(max - 1)
    .map((line) => line.trim())
    .filter(Boolean);
  return [...lines.slice(0, max - 1), tail.join(' ')];
}

// LEAD.md, which DROIDEX writes from the record and never reads back

export function renderLead(record: ProjectRecord, plan: ProjectPlan | undefined): string {
  const states = new Map(record.tasks.map((task) => [task.id, task]));
  const tasks =
    plan?.tasks.map((task) => ({
      ...task,
      resolved: states.get(task.id)?.resolvedSummary,
      state: states.get(task.id)?.state ?? 'planned',
    })) ?? [];
  return [
    `# LEAD: ${record.name}`,
    `status: ${leadStatus(
      record,
      tasks.map((task) => task.state),
    )}`,
    field('your words', record.goal),
    ...(record.integrationBranch
      ? [
          `integration branch: ${record.integrationBranch}, checked out where you run. Push it to origin before the first pull request if it is not there yet. Workers open their pull requests against it and merge them into it. Only its final merge into main involves the user.`,
        ]
      : []),
    `plan: ${plan ? 'PLAN.md' : 'not written yet'}`,
    'tasks:',
    ...(tasks.length
      ? tasks.map(
          (task) =>
            `  ${task.id} ${task.title}, ${task.harness}, ${task.state}, tasks/${task.id}/HANDOFF.md${task.resolved ? `, verified: ${task.resolved}` : ''}`,
        )
      : ['  none']),
    `waiting on you: ${record.waiting.length ? '' : 'none'}`.trimEnd(),
    ...record.waiting.map((item) => {
      const asked = item.kind === 'question' ? ` (waiting_id ${item.id})` : '';
      if (item.kind === 'gate' || !item.taskId) return `  - ${item.text}${asked}`;
      const target = item.workerId ? `${item.taskId}/${item.workerId}` : item.taskId;
      return `  - ${target}: ${item.text}${asked}`;
    }),
    `inbox: ${String(record.inbox.length)}`,
    `next wake: ${nextWake(record.wakes)}`,
    PROJECT_PROSE_GUIDE,
    '',
  ].join('\n');
}

/** The earliest timed wake, else the first pull request watched. */
function nextWake(wakes: readonly ProjectWake[]): string {
  let next: Extract<ProjectWake, { kind: 'time' }> | undefined;
  for (const wake of wakes) if (wake.kind === 'time' && (!next || wake.at < next.at)) next = wake;
  if (next) return `${new Date(next.at).toISOString()} (${next.note})`;
  for (const wake of wakes)
    if (wake.kind === 'pull-request') return `when ${wake.url} changes (${wake.note})`;
  return 'none';
}

function leadStatus(record: ProjectRecord, states: ProjectTaskState[]): string {
  if (record.waiting.length) return 'waiting on you';
  if (!states.length) return 'planning';
  if (states.includes('working')) return 'working';
  if (states.every((state) => state === 'done')) return 'done';
  if (states.includes('paused')) return 'paused';
  return 'planned';
}
