import type { ChildSessionSummary, ModelInfo, ProviderKind } from '@droidex/protocol';
import {
  AGENT_STATUS_LABEL,
  AGENT_STATUS_ORDER,
  agentStatus,
  childSessionLabel,
  isWorkingAgent,
  orderedChildSessions,
  type AgentStatus,
} from '../../lib/childSessions';
import { reasoningEffortLabel } from '../../lib/reasoningEffort';
import { PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { resolveModelProvider, type Provider } from '../ModelIcon';

/* What every surface that shows an agent draws from: the card above the
   composer, the Subagents pane, the context panel and the transcript's own line.
   Every harness reaches them through ChildSessionSummary, so nothing here may
   branch on a provider. */

export interface AgentRow {
  child: ChildSessionSummary;
  status: AgentStatus;
  name: string;
  modelName: string;
  // The reasoning level, in the words its harness uses.
  effortName?: string;
  mark: Provider;
}

export function isLiveAgentStatus(status: AgentStatus): boolean {
  return status === 'running' || status === 'pending' || status === 'queued';
}

export function buildAgentRows(input: {
  agents: readonly ChildSessionSummary[];
  models: readonly ModelInfo[];
  provider: ProviderKind | undefined;
  turnLive: boolean;
}): AgentRow[] {
  const { models, provider } = input;
  return orderedChildSessions(input.agents).map((child, index) => {
    const model = models.find((entry) => entry.id === child.modelId);
    return {
      child,
      status: agentStatus(child, input.turnLive),
      name: childSessionLabel(child, index),
      modelName: model?.displayName ?? child.modelId,
      ...(child.reasoningEffort
        ? { effortName: reasoningEffortLabel(child.reasoningEffort, provider) }
        : {}),
      mark: resolveModelProvider(
        model,
        child.modelId,
        provider === undefined ? 'default' : PROVIDER_MARKS[provider],
      ),
    };
  });
}

// How a group stands, in a few words: who is at work, else how it ended.
export function agentTally(statuses: readonly AgentStatus[]): string {
  const countOf = (status: AgentStatus) => statuses.filter((entry) => entry === status).length;
  const working = countOf('running');
  if (working === statuses.length) return `${String(working)} working`;
  if (working > 0) return `${String(working)} of ${String(statuses.length)} working`;
  return AGENT_STATUS_ORDER.filter((status) => countOf(status) > 0)
    .map((status) => `${String(countOf(status))} ${AGENT_STATUS_LABEL[status].toLowerCase()}`)
    .join(' · ');
}

// How long an agent worked, or has worked so far. Absent before it starts, and
// for one that stopped while nobody was watching.
export function agentElapsedMs(child: ChildSessionSummary, now: number): number | undefined {
  if (child.queued || child.status === 'pending' || child.startedAt === undefined) return undefined;
  const end = child.status === 'running' ? now : child.settledAt;
  return end === undefined ? undefined : Math.max(0, end - child.startedAt);
}

export interface AgentWave {
  counts: Record<AgentStatus, number>;
  // The share that has stopped, however it ended: nothing waits on those.
  progress: number;
  // The first start among the agents that did start.
  startedAt: number | undefined;
}

export function agentWave(rows: readonly AgentRow[]): AgentWave {
  const counts: AgentWave['counts'] = {
    running: 0,
    pending: 0,
    queued: 0,
    failed: 0,
    paused: 0,
    completed: 0,
  };
  let startedAt: number | undefined;
  for (const { child, status } of rows) {
    counts[status] += 1;
    if (status === 'pending' || status === 'queued' || child.startedAt === undefined) continue;
    startedAt = Math.min(startedAt ?? child.startedAt, child.startedAt);
  }
  const stopped = counts.completed + counts.failed + counts.paused;
  return { counts, progress: rows.length > 0 ? stopped / rows.length : 0, startedAt };
}

// The workflow a wave belongs to names the card; a plain wave is just "Agents".
export function agentMonitorTitle(rows: readonly AgentRow[]): string {
  const [first, ...rest] = new Set(rows.map((row) => row.child.group));
  return rest.length === 0 && first ? first : 'Agents';
}

// A launch of a workflow, told from an earlier launch of the same one by its call.
function workflowOf(child: ChildSessionSummary): string | undefined {
  return child.group === undefined ? undefined : (child.spawnLink?.id ?? child.group);
}

export interface AgentListSection {
  key: string;
  // Absent for the plain list, in spawn order, of a run with nothing to label.
  label?: string;
  rows: AgentRow[];
}

function groupRows(
  rows: readonly AgentRow[],
  keyOf: (row: AgentRow) => string,
): Map<string, AgentRow[]> {
  const groups = new Map<string, AgentRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

// A workflow's rows under the phase each declared, phases in the order they
// first appear. A pipeline spawns its phases interleaved, so labelling runs of
// rows instead would repeat every phase down the card.
function phaseSections(key: string, run: readonly AgentRow[], named: boolean): AgentListSection[] {
  return [...groupRows(run, (row) => row.child.phase ?? '')].map(([phase, rows]) => ({
    key: `${key}:${phase}`,
    label: [named || !phase ? run[0].child.group : '', phase].filter(Boolean).join(' · '),
    rows,
  }));
}

// The card's grouping, in the order the agents were started. A plain wave is one
// unlabelled list; beside a workflow it needs a label to stand apart from it.
export function agentCardSections(rows: readonly AgentRow[]): AgentListSection[] {
  const runs = groupRows(rows, (row) => workflowOf(row.child) ?? '');
  return [...runs].flatMap(([workflow, run]) => {
    if (workflow) return phaseSections(workflow, run, runs.size > 1);
    return [{ key: 'agents', ...(runs.size > 1 ? { label: 'Other agents' } : {}), rows: run }];
  });
}

const startOf = ({ child }: AgentRow): number => child.startedAt ?? 0;
const endOf = ({ child }: AgentRow): number => child.settledAt ?? child.startedAt ?? 0;
const latest = (rows: readonly AgentRow[], timeOf: (row: AgentRow) => number): number =>
  Math.max(0, ...rows.map(timeOf));

// The Subagents list, which is scanned rather than read in order, so what is
// working comes first and what ended follows, the most recent of it on top. A
// workflow keeps its phases; everything else splits into Active and Done.
export function agentListSections(rows: readonly AgentRow[]): AgentListSection[] {
  const working = (row: AgentRow) => isLiveAgentStatus(row.status);
  const plain = rows.filter((row) => workflowOf(row.child) === undefined);
  const workflows = [
    ...groupRows(
      rows.filter((row) => workflowOf(row.child) !== undefined),
      (row) => workflowOf(row.child) ?? '',
    ),
  ];
  // One workflow needs no name over each phase; several do, to tell them apart.
  const named = ([key, run]: [string, AgentRow[]]) => phaseSections(key, run, workflows.length > 1);
  const isLive = ([, run]: [string, AgentRow[]]) => run.some(working);
  const live = workflows
    .filter(isLive)
    .sort((a, b) => latest(b[1], startOf) - latest(a[1], startOf));
  const active = plain.filter(working);
  const done = plain.filter((row) => !working(row)).sort((a, b) => endOf(b) - endOf(a));
  const ended = [
    ...workflows
      .filter((workflow) => !isLive(workflow))
      .map((workflow) => ({ at: latest(workflow[1], endOf), sections: named(workflow) })),
    ...(done.length > 0
      ? [{ at: latest(done, endOf), sections: [{ key: 'done', label: 'Done', rows: done }] }]
      : []),
  ].sort((a, b) => b.at - a.at);
  return [
    ...live.flatMap(named),
    // Shown even when empty, so the pane says that nothing is working instead of
    // leaving the reader to infer it.
    ...(active.length > 0 || live.length === 0
      ? [{ key: 'active', label: 'Active', rows: active }]
      : []),
    ...ended.flatMap((run) => run.sections),
  ];
}

// What a fold keeps in view, in the order given: every agent at work, then, for
// as long as there is room, those about to be and the last to stop.
export function foldAgentRows(rows: readonly AgentRow[], limit: number): readonly AgentRow[] {
  const rank = ({ status }: AgentRow) =>
    isLiveAgentStatus(status) ? AGENT_STATUS_ORDER.indexOf(status) : AGENT_STATUS_ORDER.length;
  const working = rows.filter((row) => row.status === 'running').length;
  const kept = new Set(
    [...rows]
      .sort((a, b) => rank(a) - rank(b) || endOf(b) - endOf(a))
      .slice(0, Math.max(limit, working)),
  );
  return rows.filter((row) => kept.has(row));
}

// Delegations of one turn go out together, so a quiet stretch starts a new run.
const AGENT_RUN_GAP_MS = 15_000;

// The agents the card above the composer stands for: every run with someone
// still at work, whole, so its progress counts what already finished. A workflow
// is one run however far apart its phases start.
export function dockedAgents(
  agents: readonly ChildSessionSummary[],
  turnLive: boolean,
): ChildSessionSummary[] {
  const isWorking = (child: ChildSessionSummary) =>
    isWorkingAgent(child, turnLive) || child.groupRunning === true;
  const runs: ChildSessionSummary[][] = [];
  const workflows = new Map<string, ChildSessionSummary[]>();
  let plain: ChildSessionSummary[] = [];
  let previousStart = 0;
  const startRun = (): ChildSessionSummary[] => {
    const run: ChildSessionSummary[] = [];
    runs.push(run);
    return run;
  };
  for (const child of orderedChildSessions(agents)) {
    const workflow = workflowOf(child);
    if (workflow !== undefined) {
      const run = workflows.get(workflow) ?? startRun();
      workflows.set(workflow, run);
      run.push(child);
      continue;
    }
    const start = child.startedAt ?? child.settledAt;
    // One yet to start belongs to the run going out now, if any still is.
    const joins =
      start === undefined ? plain.some(isWorking) : start - previousStart <= AGENT_RUN_GAP_MS;
    if (!joins || plain.length === 0) plain = startRun();
    plain.push(child);
    previousStart = start ?? previousStart;
  }
  return runs.filter((run) => run.some(isWorking)).flat();
}
