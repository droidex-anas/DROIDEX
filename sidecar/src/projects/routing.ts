import {
  harnessDefinition,
  type DroidProfile,
  type ProjectPlan,
  type ProviderKind,
  type ProviderReadiness,
} from '@droidex/protocol';
import type { HarnessLimits } from '../providers/harnessLimits.js';
import { harnessNames } from '../providers/harnessNames.js';
import { latestModelPrice } from '../usage/UsagePricing.js';
import type { Team } from './formats.js';

type Limit = Awaited<ReturnType<HarnessLimits['read']>>['harnesses'][number];
type Cost = 'free' | 'low' | 'medium' | 'high' | 'unknown';

interface ModelChoice {
  defaultModel?: string;
  freeModel?: boolean;
}

interface RankInput {
  limits: readonly Limit[];
  availability: Record<
    ProviderKind,
    ModelChoice & {
      readiness: ProviderReadiness | undefined;
      profileModels?: ReadonlyMap<DroidProfile, ModelChoice>;
      renewableLogins?: ReadonlySet<'main' | DroidProfile>;
    }
  >;
  /** TEAM.md's harnesses for the work, best first. */
  preferred?: readonly ProviderKind[];
  /** Why a harness may not take the work, when it may not. */
  conflict?: (harness: ProviderKind) => string | undefined;
}

interface RouteInput extends Omit<RankInput, 'preferred' | 'conflict'> {
  taskId: string;
  plan: ProjectPlan;
  team: Pick<Team, 'routing'>;
}

export function classifyModelCost(
  model: string,
  freeModel = false,
): {
  cost: Cost;
  inputMicrousdPerMtok: number | null;
  outputMicrousdPerMtok: number | null;
} {
  const price = freeModel
    ? { inputMicrousdPerMtok: 0, outputMicrousdPerMtok: 0 }
    : latestModelPrice(model.replace(/\[[^\]]*\]$/u, '').replace(/^[^/]+\//u, ''));
  const inputMicrousdPerMtok = price?.inputMicrousdPerMtok ?? null;
  let cost: Cost;
  if (inputMicrousdPerMtok === null) cost = 'unknown';
  else if (inputMicrousdPerMtok === 0) cost = 'free';
  else if (inputMicrousdPerMtok <= 1_000_000) cost = 'low';
  else if (inputMicrousdPerMtok <= 3_000_000) cost = 'medium';
  else cost = 'high';
  return {
    cost,
    inputMicrousdPerMtok,
    outputMicrousdPerMtok: price?.outputMicrousdPerMtok ?? null,
  };
}

function words(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}+#]*/gu) ?? [];
}

function preferences(task: ProjectPlan['tasks'][number], routing: Team['routing']) {
  const title = new Set(words(task.title));
  return routing.flatMap(({ kind, harnesses }) => {
    const terms = words(kind);
    const matches =
      kind.toLowerCase() === task.owner.toLowerCase() ||
      (terms.length > 0 && terms.every((term) => title.has(term)));
    return matches ? harnesses : [];
  });
}

function resetOrder(iso: string | null) {
  return iso === null ? Number.MAX_SAFE_INTEGER : Date.parse(iso);
}

function usageWindows(row: Limit) {
  const windows = [];
  const { five_hour_used_pct: five, weekly_used_pct: week } = row;
  if (five !== null)
    windows.push({ used: five, reset: row.five_hour_resets_at, blocked: five > 80 });
  if (week !== null) windows.push({ used: week, reset: row.weekly_resets_at, blocked: week >= 90 });
  // An 81% five-hour window blocks work even with a higher, still usable weekly reading.
  return windows.sort(
    (a, b) =>
      Number(b.blocked) - Number(a.blocked) ||
      b.used - a.used ||
      resetOrder(a.reset) - resetOrder(b.reset),
  );
}

function localTime(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function choiceText(name: string, left: number | null, preferred: boolean, free: boolean) {
  const usage = left === null ? 'usage unknown' : `${String(Math.round(left))}% left`;
  const detail = `${preferred ? 'TEAM.md prefers it, ' : ''}${usage}${free ? ', free model' : ''}`;
  const full = `${name} (${detail})`;
  if (Array.from(full).length <= 40) return full;
  const compact = `${name} (${preferred ? 'TEAM.md, ' : ''}${usage}${free ? ', free' : ''})`;
  if (Array.from(compact).length <= 40) return compact;
  const label = Array.from(name);
  const space = 40 - usage.length - 3;
  return `${label.length > space ? label.slice(0, space - 1).join('') + '…' : name} (${usage})`;
}

export function routeTask({ taskId, plan, team, limits, availability }: RouteInput) {
  const task = plan.tasks.find(({ id }) => id === taskId);
  if (!task) throw new Error(`${taskId} is not in PLAN.md.`);
  const { options, skipped } = rankHarnesses({
    limits,
    availability,
    preferred: preferences(task, team.routing),
    conflict: (harness) => {
      const other = plan.tasks.find(
        (entry) =>
          entry.harness === harness && (entry.id === task.reviews || entry.reviews === taskId),
      );
      if (!other) return undefined;
      return other.id === task.reviews
        ? `builds ${other.id}, which this reviews`
        : `reviews this task in ${other.id}`;
    },
  });
  return { task: taskId, kind: task.owner, options: options.slice(0, 5), skipped };
}

/** Every harness login that can take work now, best first, and why the others cannot. */
export function rankHarnesses(
  { limits, availability, preferred = [], conflict }: RankInput,
  priority: 'routing' | 'cost' = 'routing',
) {
  const multipleProfiles = limits.filter((row) => row.harness === 'droid').length > 1;
  const skipped: { harness: ProviderKind; reason: string }[] = [];
  const candidates = [];
  for (const row of limits) {
    const { harness, profile } = row;
    if (!harnessDefinition(harness).projects) continue;
    const name =
      profile && (profile !== 'main' || multipleProfiles)
        ? `Droid ${row.label}`
        : harnessNames[harness];
    const provider = availability[harness];
    const alt = profile && profile !== 'main' ? provider.profileModels?.get(profile) : undefined;
    const { defaultModel: model, freeModel } = alt ?? provider;
    const windows = usageWindows(row);
    const binding = windows.at(0);
    const conflicting = conflict?.(harness);
    let skip;
    if (!provider.readiness) skip = 'status still loading';
    else if (provider.readiness === 'missing') skip = 'not installed';
    else if (provider.readiness === 'unauthenticated') skip = 'not signed in';
    else if (provider.readiness !== 'ready') skip = 'unavailable';
    else if (!row.signed_in && !(profile && provider.renewableLogins?.has(profile)))
      skip = 'not signed in';
    else if (conflicting) skip = conflicting;
    else if (binding?.blocked) {
      const reset = binding.reset ? `, resets ${localTime(binding.reset)}` : '';
      skip = `${String(binding.used)}% used${reset}`;
    }
    if (skip || !model) {
      skipped.push({ harness, reason: `${name} (${skip ?? 'no models available'})` });
      continue;
    }

    const index = preferred.indexOf(harness);
    const left = binding ? 100 - binding.used : null;
    const resetsAt = windows.reduce<string | null>(
      (soonest, { reset }) => (resetOrder(reset) < resetOrder(soonest) ? reset : soonest),
      null,
    );
    const { cost, inputMicrousdPerMtok, outputMicrousdPerMtok } = classifyModelCost(
      model,
      freeModel,
    );
    const usage: 'known' | 'unknown' = binding ? 'known' : 'unknown';
    candidates.push({
      preference: index < 0 ? preferred.length : index,
      inputRate: inputMicrousdPerMtok ?? Number.MAX_SAFE_INTEGER,
      outputRate: outputMicrousdPerMtok ?? Number.MAX_SAFE_INTEGER,
      option: {
        harness,
        profile,
        model,
        reason: choiceText(name, left, index >= 0, cost === 'free'),
        usage,
        left_pct: left,
        resets_at: resetsAt,
        cost,
      },
    });
  }

  candidates.sort((a, b) => {
    // Input rates order the cost buckets too, with unpriced models last.
    const price = a.inputRate - b.inputRate || a.outputRate - b.outputRate;
    if (priority === 'cost' && price) return price;
    return (
      a.preference - b.preference ||
      Number(a.option.usage === 'unknown') - Number(b.option.usage === 'unknown') ||
      resetOrder(a.option.resets_at) - resetOrder(b.option.resets_at) ||
      price ||
      (b.option.left_pct ?? 0) - (a.option.left_pct ?? 0)
    );
  });
  const options = candidates.map(({ option }, i) => ({ rank: i + 1, ...option }));
  return { options, skipped };
}
