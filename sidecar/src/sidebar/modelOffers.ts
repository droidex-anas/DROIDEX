import { LISTED_HARNESSES, type ModelInfo, type ProviderKind } from '@droidex/protocol';
import type { HarnessLimitRow, HarnessLimits } from '../providers/harnessLimits.js';
import type { ChatCatalogs } from './chatSettings.js';
import { modelAnswersTo } from './modelNames.js';

/** The first of these models, by id or name, that a harness signed in here offers and has room for, on the login with the most of it. */
export async function firstOffered(
  names: readonly string[],
  exceptModelId: string | undefined,
  catalogs: ChatCatalogs,
  limits: Pick<HarnessLimits, 'read'>,
) {
  const rows = new Map<ProviderKind, Promise<{ harnesses: HarnessLimitRow[] }>>();
  const loginsOf = async (harness: ProviderKind) => {
    const read = rows.get(harness) ?? limits.read(harness);
    rows.set(harness, read);
    const { harnesses } = await read;
    return harnesses.filter((row) => row.signed_in && row.state !== 'over');
  };
  const ready = (await catalogs.catalog())
    .filter(({ readiness }) => readiness === 'ready')
    .sort(
      (one, other) =>
        LISTED_HARNESSES.indexOf(one.provider) - LISTED_HARNESSES.indexOf(other.provider),
    );
  /** An Alt login can offer other models than the Main one its harness lists. */
  const modelsOf = async ({ profile }: HarnessLimitRow, models: readonly ModelInfo[]) => {
    if (!profile || profile === 'main') return models;
    const login = await catalogs.altCatalog(profile).catch(() => undefined);
    return login?.models ?? [];
  };
  for (const name of names) {
    const logins: { row: HarnessLimitRow; models: readonly ModelInfo[] }[] = [];
    for (const { provider, models } of ready)
      if (models.some((model) => modelAnswersTo(model, name)))
        for (const row of await loginsOf(provider)) logins.push({ row, models });
    logins.sort((one, other) => fullness(one.row) - fullness(other.row));
    for (const { row, models } of logins) {
      const model = (await modelsOf(row, models)).find(
        (one) => !one.unavailableReason && modelAnswersTo(one, name),
      );
      if (!model || model.id === exceptModelId) continue;
      return {
        harness: row.harness,
        model: model.id,
        ...(row.profile ? { profile: row.profile } : {}),
      };
    }
  }
  return undefined;
}

/** One whose use is not known, or nearly gone, comes after every one with room. */
const fullness = (row: HarnessLimitRow) =>
  row.state === 'room' ? Math.max(row.five_hour_used_pct ?? 0, row.weekly_used_pct ?? 0) : 100;
