import type { BotLoginCatalog } from '../../bot/botRouter.js';
import type { FactoryRuntime, FactorySession } from '../../DroidRuntime.js';
import type { DroidProfile } from '@droidex/protocol';
import { droidProfileLabel } from '../../droidProfiles.js';
import { mergeModelCatalog } from '../../modelCatalog.js';

export function requireAltDroidModel(
  session: FactorySession,
  modelId: string,
  profile: DroidProfile,
): void {
  const models = mergeModelCatalog([...(session.initResult.availableModels ?? [])]);
  if (models.some((model) => model.id === modelId)) return;
  const label = droidProfileLabel(profile);
  throw new Error(
    `${label} Factory account has no model "${modelId}". ` +
      (models.length
        ? `Choose an available model id: ${models.map((model) => model.id).join(', ')}.`
        : `Droid did not report the ${label} account model catalog. Reconnect the ${label} login and retry.`),
  );
}

/**
 * A Droid login's catalog for Bot routing, with the Core model its daemon
 * reports. Droid's model catalog carries no tier, so this is what lets a
 * Standard login at its line fall back to Core.
 */
export async function droidLoginCatalog(
  runtime: Pick<FactoryRuntime, 'readCoreModelId'>,
  catalog: BotLoginCatalog,
  profile?: DroidProfile,
): Promise<BotLoginCatalog> {
  const defaultCoreModelId = await runtime.readCoreModelId(profile);
  return defaultCoreModelId ? { ...catalog, defaultCoreModelId } : catalog;
}
