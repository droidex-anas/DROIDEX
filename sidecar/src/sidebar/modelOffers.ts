import {
  LISTED_HARNESSES,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
} from '@droidex/protocol';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow, HarnessLimits } from '../providers/harnessLimits.js';
import type { ChatCatalogs } from './chatSettings.js';
import { modelAnswersTo } from './modelNames.js';

/** The first of these models, by id or name, that a harness signed in here, or `only` that one, offers and has room for, on the login with the most of it. */
export async function firstOffered(
  names: readonly string[],
  exceptModelId: string | undefined,
  catalogs: ChatCatalogs,
  limits: Pick<HarnessLimits, 'read'>,
  only?: ProviderKind,
) {
  const rows = new Map<ProviderKind, Promise<{ harnesses: HarnessLimitRow[] }>>();
  const loginsOf = async (harness: ProviderKind) => {
    const read = rows.get(harness) ?? limits.read(harness);
    rows.set(harness, read);
    const { harnesses } = await read;
    return harnesses.filter((row) => row.signed_in && row.state !== 'over');
  };
  const ready = (await catalogs.catalog())
    // An Alt login of Droid's works without the Main one.
    .filter(
      ({ provider, readiness }) =>
        (only === undefined || provider === only) &&
        (readiness === 'ready' || (provider === 'droid' && readiness === 'unauthenticated')),
    )
    .sort(
      (one, other) =>
        LISTED_HARNESSES.indexOf(one.provider) - LISTED_HARNESSES.indexOf(other.provider),
    );
  /** An Alt login can offer other models than the Main one its harness lists. */
  const altModels = new Map<DroidProfile, Promise<readonly ModelInfo[]>>();
  const modelsOf = ({ profile }: HarnessLimitRow, models: readonly ModelInfo[]) => {
    if (!profile || profile === 'main') return models;
    const read =
      altModels.get(profile) ??
      catalogs.altCatalog(profile).then(
        (login) => login.models,
        () => [],
      );
    altModels.set(profile, read);
    return read;
  };
  for (const name of names) {
    const logins: { row: HarnessLimitRow; models: readonly ModelInfo[] }[] = [];
    for (const { provider, models } of ready)
      if (provider === 'droid' || models.some((model) => modelAnswersTo(model, name)))
        for (const row of await loginsOf(provider)) logins.push({ row, models });
    logins.sort((one, other) => fullness(one.row) - fullness(other.row));
    for (const { row, models } of logins) {
      const offered = (await modelsOf(row, models)).filter(
        (one) => !one.unavailableReason && modelAnswersTo(one, name),
      );
      // A custom model and its hosted twin answer to one name, so the exact id goes first.
      const model = offered.find(({ id }) => id === name) ?? offered.at(0);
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
const fullness = ({ state, windows }: HarnessLimitRow) => {
  if (state !== 'room') return 100;
  const general = windows.filter(({ pool }) => pool === null || pool === STANDARD_POOL);
  return Math.max(0, ...general.map(({ used_pct }) => used_pct));
};
